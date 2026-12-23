import { coreActivityStateSchema, vaultStatusSchema, type VaultStatus, type CoreConnection, type CoreStateEnvelope } from "@promi/protocol";
import { deferredWaitsOptions } from "./deferred-waits-query.js";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import {
  applyStateInvalidation,
  bootstrapStateOptions,
  chatSearchKey,
  chatStateOptions,
  coreStateKey,
  invalidateCoreState,
  reconcileStateRevisions,
} from "./app-state-query.js";

const connection: CoreConnection = {
  httpOrigin: "http://127.0.0.1:34567",
  serverId: "00000000-0000-4000-8000-000000000001",
  webSocketUrl: "ws://127.0.0.1:34567/pi",
  token: "test-token-that-is-deliberately-long-enough",
};

const models: CoreStateEnvelope = {
  section: "models",
  revision: 5,
  state: { modelProviders: [] },
};
const chats: CoreStateEnvelope = {
  section: "chats",
  revision: 7,
  state: { tags: [], chats: [], workingSessionIds: [] },
};

describe("sectioned app state", () => {
  it("refreshes Vault metadata for new notices, not every unchanged periodic sync", () => {
    const client = new QueryClient();
    const key = [...coreStateKey(connection, "settings"), "private-vault", "status"];
    const seed = () => client.setQueryData(key, vaultStatusSchema.parse({ state: "unlocked", revision: 1, epoch: 1, hardwareEnrolled: false }));
    const revisions = { bootstrap: 1, chats: 1, settings: 7, models: 1, activity: 1, automations: 1 };
    seed();
    reconcileStateRevisions(client, connection, revisions);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    seed();
    reconcileStateRevisions(client, connection, revisions);
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    applyStateInvalidation(client, connection, { section: "settings", revision: 8 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    seed();
    reconcileStateRevisions(client, connection, { ...revisions, settings: 8 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    client.clear();
  });

  it("re-reads after an initial in-flight metadata response predates a lock notice", async () => {
    const client = new QueryClient();
    const key = [...coreStateKey(connection, "settings"), "private-vault", "status"];
    let release!: (value: VaultStatus) => void;
    const old = new Promise<VaultStatus>((resolve) => { release = resolve; });
    let calls = 0;
    let observedLocked!: () => void;
    const locked = new Promise<void>((resolve) => { observedLocked = resolve; });
    const observer = new QueryObserver(client, {
      queryKey: key, staleTime: Infinity, retry: false,
      queryFn: () => ++calls === 1 ? old : Promise.resolve(vaultStatusSchema.parse({ state: "locked", revision: 1, epoch: 2, hardwareEnrolled: false })),
    });
    const unsubscribe = observer.subscribe((result) => { if (result.data?.state === "locked") observedLocked(); });
    try {
      applyStateInvalidation(client, connection, { section: "settings", revision: 9 });
      release(vaultStatusSchema.parse({ state: "unlocked", revision: 1, epoch: 1, hardwareEnrolled: false }));
      await locked;
      expect(calls).toBe(2);
    } finally { unsubscribe(); client.clear(); }
  });
  it("refreshes separate wait lists on activity revision changes and explicit writes, not every unchanged 15s sync", async () => {
    const client = new QueryClient();
    const key = deferredWaitsOptions(connection, "chat-a").queryKey;
    const other = deferredWaitsOptions({ ...connection, serverId: "another-core" }, "chat-a").queryKey;
    const activity: CoreStateEnvelope = { section: "activity", revision: 7, state: coreActivityStateSchema.parse({}) };
    client.setQueryData(coreStateKey(connection, "activity"), activity);
    client.setQueryData(other, { waits: [] });
    const seed = () => client.setQueryData(key, { waits: [] });
    seed();
    applyStateInvalidation(client, connection, { section: "models", revision: 8 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    // First observation of revision 7 still invalidates waits even when activity is already at 7.
    applyStateInvalidation(client, connection, { section: "activity", revision: 7 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryState(coreStateKey(connection, "activity"))?.isInvalidated).toBe(false);
    // Repeated periodic sync at the same activity revision must not trigger a 15s refetch storm.
    seed();
    reconcileStateRevisions(client, connection, { bootstrap: 1, chats: 1, settings: 1, models: 1, activity: 7, automations: 1 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    // Advancing activity revision invalidates waits once, then stays quiet at the new revision.
    reconcileStateRevisions(client, connection, { bootstrap: 1, chats: 1, settings: 1, models: 1, activity: 8, automations: 1 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    seed();
    reconcileStateRevisions(client, connection, { bootstrap: 1, chats: 1, settings: 1, models: 1, activity: 8, automations: 1 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    // Explicit local activity writes always invalidate waits immediately.
    await invalidateCoreState(client, connection, "activity");
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
    client.clear();
  });

  it("keeps previous bootstrap and chat data while reconnecting to a restarted core", () => {
    const previousChats: CoreStateEnvelope = {
      section: "chats",
      revision: 3,
      state: { tags: [], chats: [], workingSessionIds: [] },
    };
    const chatOptions = chatStateOptions(connection);
    const bootstrapOptions = bootstrapStateOptions(connection);
    expect(typeof chatOptions.placeholderData).toBe("function");
    expect(typeof bootstrapOptions.placeholderData).toBe("function");
    expect(
      (chatOptions.placeholderData as (prev: unknown) => unknown)(previousChats),
    ).toBe(previousChats);
  });
  it("does not reuse state from an earlier core process at the same origin", () => {
    const restarted = {
      ...connection,
      serverId: "00000000-0000-4000-8000-000000000002",
    };

    expect(coreStateKey(restarted, "activity"))
      .not.toEqual(coreStateKey(connection, "activity"));
  });

  it("re-reads only the search that was still opening when a chat changed", async () => {
    const client = new QueryClient();
    let release!: (value: string) => void;
    const pending = new Promise<string>(resolve => { release = resolve; });
    let openingReads = 0, readyReads = 0;
    const opening = new QueryObserver(client, {
      queryKey: [...chatSearchKey(connection), "opening"], staleTime: Infinity,
      queryFn: () => ++openingReads === 1 ? pending : Promise.resolve("new title"),
    });
    const ready = new QueryObserver(client, {
      queryKey: [...chatSearchKey(connection), "ready"], staleTime: Infinity, initialData: "old title",
      queryFn: async () => { readyReads++; return "new title"; },
    });
    const closeOpening = opening.subscribe(() => {}), closeReady = ready.subscribe(() => {});
    try {
      const refresh = invalidateCoreState(client, connection, "chats");
      release("old title");
      await refresh;
      expect(opening.getCurrentResult().data).toBe("new title");
      expect(openingReads).toBe(2);
      expect(readyReads).toBe(1);
    } finally { closeOpening(); closeReady(); client.clear(); }
  });

  it("refreshes cached searches for local writes, chat pushes and missed revision updates", async () => {
    const client = new QueryClient();
    const key = [...chatSearchKey(connection), "launch -archive +2days"] as const;
    const other = [...chatSearchKey({ ...connection, serverId: "another-core" }), "launch"] as const;
    const seed = () => client.setQueryData(key, [{ title: "First title" }]);
    client.setQueryData(coreStateKey(connection, "chats"), chats);
    client.setQueryData(other, []);
    seed();
    applyStateInvalidation(client, connection, { section: "models", revision: 6 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    applyStateInvalidation(client, connection, { section: "chats", revision: 7 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    applyStateInvalidation(client, connection, { section: "chats", revision: 8 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    seed();
    reconcileStateRevisions(client, connection, { bootstrap: 1, chats: 8, settings: 1, models: 6, activity: 1, automations: 1 });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    seed();
    await invalidateCoreState(client, connection, "settings");
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    await invalidateCoreState(client, connection, "chats");
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
    client.clear();
  });

  it("ignores old invalidations and invalidates only a newer section", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(coreStateKey(connection, "models"), models);
    queryClient.setQueryData(coreStateKey(connection, "chats"), chats);

    applyStateInvalidation(queryClient, connection, { section: "models", revision: 5 });
    expect(queryClient.getQueryState(coreStateKey(connection, "models"))?.isInvalidated).toBe(false);

    applyStateInvalidation(queryClient, connection, { section: "models", revision: 6 });
    expect(queryClient.getQueryState(coreStateKey(connection, "models"))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(coreStateKey(connection, "chats"))?.isInvalidated).toBe(false);
  });

  it("reconciles only sections behind a sync revision map", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(coreStateKey(connection, "models"), models);
    queryClient.setQueryData(coreStateKey(connection, "chats"), chats);

    reconcileStateRevisions(queryClient, connection, {
      bootstrap: 1,
      chats: 7,
      settings: 1,
      models: 6,
      activity: 1,
      automations: 1,
    });

    expect(queryClient.getQueryState(coreStateKey(connection, "models"))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(coreStateKey(connection, "chats"))?.isInvalidated).toBe(false);
  });
});
