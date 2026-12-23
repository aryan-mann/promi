import { expect, it, vi } from "vitest";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { ActionCards } from "../src/core/state/action-cards.js";
import { NativeMcpSignIn } from "../src/core/system/mcp/sign-in.js";
import { pluginActionCard, registerPluginActionCards, withPluginActionCardRegistration, type NativePluginHost } from "@promi/runtime/plugins";

const base = { sessionId: "chat-1", title: "Import report", buttonLabel: "Import", assertCurrent: () => {} };

it("shows the proposal without running it, then claims it once and reports its actual result", async () => {
  const broker = new InteractionBroker();
  try {
    let finish!: (status: "completed") => void;
    const run = vi.fn(() => new Promise<"completed">(resolve => { finish = resolve; }));
    const card = broker.actions.offer({ ...base, description: "Import Weekly report", run });
    expect(broker.snapshot()).toMatchObject([{ id: card.id, kind: "action_card", state: "ready", description: "Import Weekly report" }]);
    expect(run).not.toHaveBeenCalled();
    expect(() => broker.respond({ kind: "confirm", interactionId: card.id, confirmed: true })).toThrow();
    broker.respond({ kind: "action_card", interactionId: card.id });
    expect(() => broker.respond({ kind: "action_card", interactionId: card.id })).toThrow();
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    expect(broker.snapshot()).toMatchObject([{ state: "running" }]);
    finish("completed");
    await expect(card.completed).resolves.toBe("completed");
    expect(broker.snapshot()).toEqual([]);
  } finally { broker.close(); }
});

it("doesn't run cancelled, revoked or expired offers; once dispatched won't claim cancellation prevented an effect", async () => {
  vi.useFakeTimers();
  const cards = new ActionCards(() => {}, 1_000);
  try {
    const revocation = new AbortController();
    const run = vi.fn(async () => "completed" as const);
    const revoked = cards.offer({ ...base, run, signal: revocation.signal });
    revocation.abort();
    expect(() => cards.start(revoked.id)).toThrow();
    await expect(revoked.completed).resolves.toBe("cancelled");
    const expired = cards.offer({ ...base, run });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(expired.completed).resolves.toBe("expired");
    const cancelled = cards.offer({ ...base, run });
    cards.cancelChat("chat-1");
    await expect(cancelled.completed).resolves.toBe("cancelled");
    expect(run).not.toHaveBeenCalled();
    let running: AbortSignal | undefined;
    const started = cards.offer({ ...base, run: async signal => {
      running = signal;
      return new Promise(resolve => signal.addEventListener("abort", () => resolve("cancelled"), { once: true }));
    } });
    cards.start(started.id); await Promise.resolve();
    cards.cancel(started.id);
    expect(running?.aborted).toBe(true);
    await expect(started.completed).resolves.toBe("interrupted");
  } finally { cards.close(); vi.useRealTimers(); }
});

it("keeps private sign-in scoped to the card and observes the actual connection rather than the button click", async () => {
  const cards = new ActionCards(() => {});
  try {
    const owner = new AbortController(), reconnect = vi.fn(async () => {});
    const authenticate = vi.fn(async (hooks: Parameters<ConstructorParameters<typeof NativeMcpSignIn>[1]>[0]) => {
      hooks.onAuthorizationUrl?.("https://provider.example/authorize?redirect_uri=https%3A%2F%2Fcallback.example%2Freturn&state=SYNTHETIC-STATE");
      expect(await hooks.onAuthorizationInput?.("Mock callback", owner.signal)).toContain("code=SYNTHETIC-CODE");
    });
    const signIn = new NativeMcpSignIn({ signal: owner.signal, assertCurrent: () => owner.signal.throwIfAborted(), assertFresh: async () => owner.signal.throwIfAborted(), dispose: () => owner.abort() }, authenticate, reconnect, () => {});
    const scope = "test-card-scope";
    const card = cards.offer({ ...base, signIn: { server: "calendar", request: input => signIn.update(input, scope) }, run: signal => signIn.claimCard(scope, signal) });
    expect(authenticate).not.toHaveBeenCalled();
    expect(() => cards.start(card.id)).toThrow();
    await expect(cards.updateSignIn(card.id, "different", { action: "start" })).rejects.toThrow();
    const start = await cards.updateSignIn(card.id, "calendar", { action: "start" });
    if (start.status !== "pending") throw new Error("Expected a pending callback");
    expect(JSON.stringify(cards.snapshot())).not.toContain("SYNTHETIC-STATE");
    expect(reconnect).not.toHaveBeenCalled();
    await expect(signIn.update({ action: "start" })).rejects.toThrow("belongs to another request");
    await expect(cards.updateSignIn(card.id, "calendar", { action: "submit", id: start.id, redirectUrl: "https://callback.example/return?state=WRONG&code=SYNTHETIC-CODE" })).rejects.toThrow("Invalid sign-in redirect");
    await cards.updateSignIn(card.id, "calendar", { action: "submit", id: start.id, redirectUrl: "https://callback.example/return?state=SYNTHETIC-STATE&code=SYNTHETIC-CODE" });
    await expect(card.completed).resolves.toBe("completed");
    expect(authenticate).toHaveBeenCalledTimes(1);
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(cards.snapshot()).toEqual([]);
  } finally { cards.close(); }
});

it("registers plugin actions only in their exact factory and drops them on disposal", async () => {
  const disposal: (() => void | Promise<void>)[] = [];
  const host: NativePluginHost = { source: { plugin: "sample", root: "", digest: "d", identity: "i", revision: "r", epoch: 1 },
    info: { host: "promi", nativeContract: 1, sectionPrefix: "plugin_sample_" }, settings: () => ({}),
    onDispose: cleanup => { disposal.push(cleanup); }, call: async () => null };
  const action = { name: "import", title: "Import", buttonLabel: "Import", describe: () => "Import the selected report", run: async () => "completed" as const };
  expect(() => registerPluginActionCards(host, [action])).toThrow();
  await withPluginActionCardRegistration(host, () => registerPluginActionCards(host, [action]));
  expect(pluginActionCard(host, "import")).toMatchObject({ name: "import", title: "Import" });
  expect(pluginActionCard({ ...host }, "import")).toBeUndefined();
  await expect(withPluginActionCardRegistration(host, () => {})).rejects.toThrow();
  for (const clean of disposal) await clean();
  expect(pluginActionCard(host, "import")).toBeUndefined();
});
