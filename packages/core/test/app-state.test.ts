import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { createAppPaths, type AppPaths } from "@promi/config";
import { describe, expect, it, vi } from "vitest";

import { AppStateService } from "../src/core/state/app-state.js";
import type { InteractionBroker } from "../src/core/state/interaction-broker.js";
import type { InterruptibleOperationBroker } from "../src/core/state/interruptible-operations.js";
import type { ProductConfigStore } from "../src/core/config/store.js";
import { SessionStore } from "../src/core/chats/session-store.js";
import type { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";

describe("AppStateService", () => {
  it("bounds diagnostics to the most recent entries", () => {
    const state = createState();

    for (let index = 0; index < 105; index += 1) {
      state.addDiagnostic({
        level: "error",
        source: `source-${index}`,
        message: `failure-${index}`,
      });
    }

    const diagnostics = state.snapshot().diagnostics;
    expect(diagnostics).toHaveLength(100);
    expect(diagnostics[0]?.source).toBe("source-5");
    expect(diagnostics.at(-1)?.source).toBe("source-104");
  });

  it("keeps only the latest cache-miss notice for each chat", () => {
    const state = createState();

    state.addCacheMissNotice("chat-1", 6_000, 0.006);
    state.addCacheMissNotice("chat-2", 7_000, 0.007);
    state.addCacheMissNotice("chat-1", 6_500, 0.0065);

    expect(state.snapshot().notices).toEqual([
      expect.objectContaining({ sessionId: "chat-2", missedTokens: 7_000 }),
      expect.objectContaining({ sessionId: "chat-1", missedTokens: 6_500 }),
    ]);
    state.close();
  });

  it("queues canvas presentations and clears them with session status", () => {
    const state = createState();

    state.presentItem("chat-1", { kind: "file", config: { path: "/tmp/one.md" } });
    state.presentItem("chat-1", {
      kind: "local_review",
      config: { repoPath: "/tmp/apiary" },
    });

    expect(state.snapshot().canvasPresentations).toHaveLength(2);
    state.clearSessionStatus("chat-1");
    expect(state.snapshot().canvasPresentations).toEqual([]);
    state.close();
  });

  it("publishes typed canvas presentations without dropping rapid requests", () => {
    const state = createState();

    state.presentItem("chat-1", { kind: "file", config: { path: "/tmp/readme.md" } });
    state.presentItem("chat-1", {
      kind: "local_review",
      config: { repoPath: "/tmp/apiary" },
    });

    expect(state.snapshot().canvasPresentations).toEqual([
      expect.objectContaining({
        sessionId: "chat-1",
        item: { kind: "file", config: { path: "/tmp/readme.md" } },
      }),
      expect.objectContaining({
        sessionId: "chat-1",
        item: {
          kind: "local_review",
          config: { repoPath: "/tmp/apiary" },
        },
      }),
    ]);
  });

  it("records the first time a canvas showed a presentation, only for its own chat", () => {
    const state = createState();
    const events: string[] = [];
    const unsubscribe = state.subscribe((event) => events.push(event.section));
    const presented = state.presentItem("chat-1", { kind: "file", config: { path: "/tmp/report.html" } });
    events.length = 0;

    expect(state.markPresentationOpened("chat-2", presented.id)).toBe(false);
    expect(state.markPresentationOpened("chat-1", "missing")).toBe(false);
    expect(events).toEqual([]);
    expect(state.markPresentationOpened("chat-1", presented.id)).toBe(true);
    const openedAt = state.snapshot().canvasPresentations?.[0]?.openedAt;
    expect(openedAt).toEqual(expect.any(Number));
    expect(events).toEqual(["activity"]);

    // Another window showing it later keeps the first time and publishes nothing new.
    expect(state.markPresentationOpened("chat-1", presented.id)).toBe(true);
    expect(state.snapshot().canvasPresentations?.[0]?.openedAt).toBe(openedAt);
    expect(events).toEqual(["activity"]);
    unsubscribe();
    state.close();
  });

  it("publishes live working chat membership without duplicate revisions", () => {
    const state = createState();
    const events: Array<{ section: string; revision: number }> = [];
    const unsubscribe = state.subscribe((event) => events.push(event));

    state.setSessionWorking("chat-1", true);
    state.setSessionWorking("chat-1", true);
    expect(state.snapshotSection("chats")).toMatchObject({
      revision: 2,
      state: { workingSessionIds: ["chat-1"] },
    });
    state.setSessionWorking("chat-1", false);

    expect(events).toEqual([
      { section: "chats", revision: 2 },
      { section: "chats", revision: 3 },
    ]);
    expect(state.snapshotSection("chats")).toMatchObject({
      revision: 3,
      state: { workingSessionIds: [] },
    });

    unsubscribe();
    state.close();
  });

  it("revises and publishes only the resource section that changed", () => {
    const state = createState();
    const events: Array<{ section: string; revision: number }> = [];
    const unsubscribe = state.subscribe((event) => events.push(event));

    state.setSessionContextUsage("chat-1", {
      tokens: 20,
      contextWindow: 100,
      percent: 20,
    });
    state.addDiagnostic({ level: "error", source: "test", message: "broken" });
    state.refresh("chats");

    expect(events).toEqual([
      { section: "activity", revision: 2 },
      { section: "bootstrap", revision: 2 },
      { section: "chats", revision: 2 },
    ]);
    expect(state.snapshotSection("activity")).toMatchObject({
      section: "activity",
      revision: 2,
      state: { contextUsage: { "chat-1": { tokens: 20 } } },
    });
    expect(state.snapshotSection("models")).toEqual({
      section: "models",
      revision: 1,
      state: { modelProviders: [] },
    });

    unsubscribe();
    state.close();
  });

  it("ignores its own SQLite writes but publishes external commits and profile replacements", async () => {
    const { state, paths, sessions } = createStateWithPaths();
    const external = new DatabaseSync(paths.databaseFile);
    const events: string[] = [];
    state.subscribe(event => events.push(event.section));
    try {
      state.start();
      sessions.patch("profile", { lastViewedAt: 10 });
      state.refresh("chats");
      await delay(250);
      expect(events.splice(0)).toEqual(["chats"]);

      external.prepare("UPDATE chats SET title = ? WHERE id = ?").run("External rename", "profile");
      // Reading the new row before the watcher fires must not consume its invalidation.
      expect(sessions.get("profile")?.title).toBe("External rename");
      await vi.waitFor(() => expect(events).toEqual(["bootstrap", "chats", "automations"]));
      events.length = 0;

      const replacement = `${paths.userInfoFile}.tmp`;
      writeFileSync(replacement, "Updated profile\n");
      renameSync(replacement, paths.userInfoFile);
      await vi.waitFor(() => expect(events).toEqual(["bootstrap", "chats", "automations"]));
    } finally {
      state.close();
      external.close();
      sessions.close();
      rmSync(paths.root, { recursive: true, force: true });
    }
  });

  it("names the permanent Main Chat without any onboarding state", () => {
    const snapshot = createState().snapshot();
    expect(snapshot.mainChat).toEqual({ sessionId: "profile" });
    expect("onboarding" in snapshot).toBe(false);
  });
});

function createState(): AppStateService {
  return createStateWithPaths().state;
}

function createStateWithPaths(): {
  state: AppStateService;
  paths: AppPaths;
  sessions: SessionStore;
} {
  const root = mkdtempSync(join(tmpdir(), "prom-app-state-"));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  const sessions = SessionStore.load(paths.databaseFile);
  sessions.upsert({
    id: "profile",
    sessionFile: "",
    title: "Profile",
    kind: "profile",
    createdAt: 1,
    updatedAt: 1,
    tags: [],
    archived: false,
    trustedDirectories: [],
  });
  const subscribable = {
    subscribe: () => () => {},
    snapshot: () => [],
    extensionUiSnapshot: () => ({ notifications: [], statuses: [], widgets: [] }),
  };
  const config = {
    subscribe: () => () => {},
    snapshot: () => ({
      value: { sandbox: { enabled: true, passGithubToken: false } },
      availability: { githubToken: false },
    }),
    unreadable: () => undefined,
  };
  const trustedDirectories = {
    snapshot: () => ({
      workspaceDirectory: root,
      trustedDirectories: [],
    }),
    unreadable: () => undefined,
  };
  return {
    paths,
    sessions,
    state: new AppStateService(
      paths,
      sessions,
      subscribable as unknown as InteractionBroker,
      subscribable as unknown as InterruptibleOperationBroker,
      trustedDirectories as unknown as TrustedDirectories,
      config as unknown as ProductConfigStore,
      { subscribe: subscribable.subscribe, summaries: () => ({}) },
    ),
  };
}
