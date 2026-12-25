import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppPaths } from "@promi/config";
import { AgentDoc, context, defineExtension, defineTool, schema, type ConversationId, type ToolExecutionApi } from "@promi/runtime/native";
import { AssistantMessageEventStream, fauxProvider } from "@promi/runtime/models";
import { createNativePlatformLifecycle } from "../src/core/lifecycle/platform-lifecycle.js";
import { openNativeApplication } from "../src/core/lifecycle/bootstrap.js";
import { PluginIdleWindowTimeout, waitForIdlePublication } from "../src/core/system/product-tools/platform-publication.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";

const bg = context.BACKGROUND_CONTEXT;

function parseTextOutput(result: { output?: ReadonlyArray<{ type: string; text?: string }> }): unknown {
  const first = result.output?.[0];
  expect(first?.type).toBe("text");
  return JSON.parse(first?.text ?? "{}");
}

describe("app tool connections operations", () => {
  const makeLifecycle = (overrides?: Partial<Parameters<typeof createNativePlatformLifecycle>[0]>) => {
    const queuedReloads: string[] = [];
    const queuedConnectionReloads: Array<{ chatId: string; server?: string }> = [];
    const offeredSignIns: Array<{ server: string; chatId: string }> = [];
    const extension = createNativePlatformLifecycle({
      interactions: new InteractionBroker(),
      queueReload: (chatId) => { queuedReloads.push(chatId); },
      connections: {
        status: () => ({ servers: [{ server: "linear", status: "connected", tools: 3 }] }),
        queueReload: (chatId, server) => { queuedConnectionReloads.push({ chatId, ...(server ? { server } : {}) }); },
        offerSignIn: (server, chatId) => { offeredSignIns.push({ server, chatId }); return { status: "offered", id: "card-1" }; },
      },
      authorize: async () => ({
        publicId: "chat-1",
        interactive: true,
        automation: false,
        assertCurrent: () => {},
      }),
      ...overrides,
    });
    const tool = extension.tools![0]!;
    const execute = (input: Record<string, unknown>) => tool.execute(input as never, {} as ToolExecutionApi, bg);
    return { execute, queuedReloads, queuedConnectionReloads, offeredSignIns };
  };

  it("supports status, per-server reload, full reload, sign_in, and backward-compatible kind", async () => {
    const { execute, queuedReloads, queuedConnectionReloads, offeredSignIns } = makeLifecycle();

    const status = parseTextOutput(await execute({ op: "connections", action: "status" }));
    expect(status).toEqual({ servers: [{ server: "linear", status: "connected", tools: 3 }] });

    const reloadOne = parseTextOutput(await execute({ op: "connections", action: "reload", server: "linear" }));
    expect(reloadOne).toMatchObject({ status: "queued", server: "linear" });
    expect(queuedConnectionReloads).toEqual([{ chatId: "chat-1", server: "linear" }]);

    const reloadAll = parseTextOutput(await execute({ op: "connections", action: "reload" }));
    expect(reloadAll).toMatchObject({ status: "queued" });
    expect(queuedConnectionReloads).toEqual([{ chatId: "chat-1", server: "linear" }, { chatId: "chat-1" }]);

    const signIn = parseTextOutput(await execute({ op: "connections", action: "sign_in", server: "linear" }));
    expect(signIn).toEqual({ status: "offered", id: "card-1" });
    expect(offeredSignIns).toEqual([{ server: "linear", chatId: "chat-1" }]);

    const legacy = parseTextOutput(await execute({ kind: "reload" }));
    expect(legacy).toMatchObject({ status: "queued" });
    expect(queuedReloads).toEqual(["chat-1"]);
  });

  it("rejects mixing op and kind, missing server on sign_in, and non-interactive reload", async () => {
    const { execute } = makeLifecycle();
    await expect(execute({ op: "connections", kind: "reload" })).rejects.toThrow("either op or kind");
    await expect(execute({ op: "connections", action: "sign_in" })).rejects.toThrow("requires server");
    await expect(execute({})).rejects.toThrow("Pass kind or op");

    const nonInteractive = makeLifecycle({
      authorize: async () => ({
        publicId: "auto-1",
        interactive: false,
        automation: true,
        assertCurrent: () => {},
      }),
    });
    // Reading status is allowed from any authorized chat; reload/sign_in require interactive.
    await expect(nonInteractive.execute({ op: "connections", action: "status" })).resolves.toBeDefined();
    await expect(nonInteractive.execute({ op: "connections", action: "reload" })).rejects.toThrow("interactive");
  });
});

describe("publication blocker visibility", () => {
  it("names concrete blocking chats and automation runs when the idle window expires", async () => {
    const check = vi.fn(async () => [
      { conversationId: 42 as ConversationId, reason: "active-callback-unknown-task-or-nonmetadata-phase" },
    ]);
    await expect(
      waitForIdlePublication(
        check,
        false,
        performance.now() - 1,
        (blocker) => blocker.conversationId === (42 as ConversationId) ? 'an automation run ("Daily Digest")' : undefined,
      ),
    ).rejects.toThrow(PluginIdleWindowTimeout);

    await expect(
      waitForIdlePublication(
        check,
        false,
        performance.now() - 1,
        (blocker) => blocker.conversationId === (42 as ConversationId) ? 'an automation run ("Daily Digest")' : undefined,
      ),
    ).rejects.toThrow('an automation run ("Daily Digest")');
  });
});

describe("dynamic root extension binding and zero-write rebind", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("resolves newly installed extensions dynamically without per-chat rebind writes and skips archived chats", async () => {
    const root = mkdtempSync(join(tmpdir(), "promi-dynamic-rebind-"));
    dirs.push(root);
    const paths = createAppPaths({ home: root, env: { PROMI_PROFILE_HOME: join(root, "profile") } });
    const app = await openNativeApplication({ paths, scriptedProviders: [] });
    try {
      const chatLease = await app.service.createSession({ name: "Active Chat" });
      const activeId = chatLease.runtime.sessionId;
      await chatLease.release();

      const archivedLease = await app.service.createSession({ name: "Archived Chat" });
      const archivedId = archivedLease.runtime.sessionId;
      await archivedLease.release();
      app.service.updateChat(archivedId, { archived: true });

      const activeConv = await app.runtime.conversation(activeId);
      const archivedConv = await app.runtime.conversation(archivedId);

      // Fresh root chats leave AgentDoc.extensions unset so they inherit settings.extensions dynamically.
      const beforeDoc = await app.runtime.engine.snapshot(AgentDoc, activeConv.id, bg);
      expect(beforeDoc?.extensions).toBeUndefined();

      // Installing a new extension makes its tool visible immediately on root chats with zero rebind writes.
      const dynamicExt = defineExtension({
        name: "plugin.dynamic-test",
        tools: [defineTool({
          name: "dynamic_ping",
          description: "Ping",
          parameters: schema.obj({}),
          execute: async () => ({ output: [{ type: "text", text: "pong" }] }),
        })],
      });
      app.runtime.install(dynamicExt);

      const activeAgent = await activeConv.agent(bg);
      expect(activeAgent.callable.some(t => t.name === "dynamic_ping")).toBe(true);
      expect(activeAgent.extensions.at(-1)?.name).toBe("promi.permissions");

      // Simulate a legacy archived chat with an explicit stored extension array:
      // rebindNativePluginResources skips archived non-observed chats, and opening lazily reconciles it.
      await archivedConv.commit(async tx => {
        const doc = await tx.doc(AgentDoc, archivedConv.id);
        doc.extensions = ["promi.prompts"];
      }, bg);
      await app.service.rebindNativePluginResources();
      expect((await app.runtime.engine.snapshot(AgentDoc, archivedConv.id, bg))?.extensions).toEqual(["promi.prompts"]);

      const reopened = await app.service.openSession(archivedId);
      await reopened.release();
      expect((await app.runtime.engine.snapshot(AgentDoc, archivedConv.id, bg))?.extensions).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("aborts interrupted automation runs on startup so they do not resurrect or block reload", async () => {
    const root = mkdtempSync(join(tmpdir(), "promi-interrupted-auto-"));
    dirs.push(root);
    const paths = createAppPaths({ home: root, env: { PROMI_PROFILE_HOME: join(root, "profile") } });

    let runChatId = "";
    let runId = "";
    let resolveStarted!: () => void;
    const providerStarted = new Promise<void>(resolve => { resolveStarted = resolve; });
    const faux1 = fauxProvider({ tokensPerSecond: Infinity });
    const hangingStream = (_model: unknown, _input: unknown, options?: { signal?: AbortSignal }) => {
      resolveStarted();
      const output = new AssistantMessageEventStream();
      options?.signal?.addEventListener("abort", () => { output.end(); }, { once: true });
      return output;
    };
    const provider1 = { ...faux1.provider, stream: hangingStream as typeof faux1.provider.stream, streamSimple: hangingStream as typeof faux1.provider.streamSimple };
    const modelRef = { provider: faux1.provider.id, id: faux1.getModel().id };

    const app1 = await openNativeApplication({ paths, scriptedProviders: [provider1] });
    try {
      await fetch(`${app1.connection.httpOrigin}/app/models/providers/${encodeURIComponent(faux1.provider.id)}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${app1.connection.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });

      // Create an automation and run it through the real HTTP endpoint.
      const createRes = await fetch(`${app1.connection.httpOrigin}/app/automations`, {
        method: "POST",
        headers: { Authorization: `Bearer ${app1.connection.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Daily Digest",
          enabled: true,
          trigger: { kind: "manual" },
          prompt: "Run daily digest",
          runVisibility: "hidden",
          model: modelRef,
          thinkingLevel: "off",
        }),
      });
      expect(createRes.ok).toBe(true);
      const created = await createRes.json() as { id: string; revision: number };

      const runRes = await fetch(`${app1.connection.httpOrigin}/app/automations/${created.id}/run`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${app1.connection.token}`,
          "Content-Type": "application/json",
          "If-Match": `"${created.revision}"`,
        },
        body: JSON.stringify({}),
      });
      expect(runRes.ok).toBe(true);
      const startedRun = await runRes.json() as { id: string; sessionId: string };
      runId = startedRun.id;
      runChatId = startedRun.sessionId;

      // Wait until the automation run actually enters the hanging provider call.
      await providerStarted;
      const conv = await app1.runtime.conversation(runChatId);
      const beforeClose = await app1.runtime.engine.inspect(bg);
      expect(
        beforeClose.submissions.some(s => s.conversationId === conv.id)
        || beforeClose.tasks.some(t => t.record.conversationId === conv.id),
      ).toBe(true);
    } finally {
      await app1.close();
    }

    // Reopen with a counting provider: the interrupted automation must be failed and aborted
    // BEFORE runtime.resume(), so it never makes another model call or blocks reload.
    let reopenedCalls = 0;
    const faux2 = fauxProvider({ tokensPerSecond: Infinity });
    const countingStream = (_model: unknown, _input: unknown, options?: { signal?: AbortSignal }) => {
      reopenedCalls += 1;
      const output = new AssistantMessageEventStream();
      options?.signal?.addEventListener("abort", () => { output.end(); }, { once: true });
      return output;
    };
    const provider2 = { ...faux2.provider, id: faux1.provider.id, stream: countingStream as typeof faux2.provider.stream, streamSimple: countingStream as typeof faux2.provider.streamSimple };

    const app2 = await openNativeApplication({ paths, scriptedProviders: [provider2] });
    try {
      const conv = await app2.runtime.conversation(runChatId);
      // Let the scheduler run the startup abort handler (not the LLM call) and settle.
      await conv.waitForIdle(bg);
      const inspection = await app2.runtime.engine.inspect(bg);
      expect(reopenedCalls).toBe(0);
      expect(inspection.submissions.some(s => s.conversationId === conv.id)).toBe(false);
      expect(inspection.tasks.some(t => t.record.conversationId === conv.id)).toBe(false);

      const automationsRes = await fetch(`${app2.connection.httpOrigin}/app/state/automations`, {
        headers: { Authorization: `Bearer ${app2.connection.token}` },
      });
      expect(automationsRes.ok).toBe(true);
      const automationsState = await automationsRes.json() as { state: { runs: Array<{ id: string; status: string; error?: string }> } };
      const restartedRun = automationsState.state.runs.find(r => r.id === runId);
      expect(restartedRun?.status).toBe("failed");
      expect(restartedRun?.error).toBeTruthy();

      // Reload succeeds immediately with no stale automation blocker.
      const reloadRes = await fetch(`${app2.connection.httpOrigin}/app/reload`, {
        method: "POST",
        headers: { Authorization: `Bearer ${app2.connection.token}`, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(reloadRes.ok).toBe(true);
    } finally {
      await app2.close();
    }
  });
});
