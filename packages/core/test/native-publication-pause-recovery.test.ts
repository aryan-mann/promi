// UNRUN. Real LifecycleGate and native Harness; no app-integration claim.
import { afterEach, expect, it, vi } from "vitest";
import { createNativeFoundation, PromiRuntime } from "@promi/runtime";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@promi/runtime/testing";
import { context, defineExtension, defineTool, InboxDoc, MemoryStorage, schema } from "@promi/runtime/native";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { nativePluginPublicationBarrier } from "../src/core/system/plugins/composition.js";
import { createNativePlatformSchedules } from "../src/core/lifecycle/platform-composition.js";
import { PUBLICATION_DRAIN_MS } from "../src/core/system/product-tools/platform-publication.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function setup() {
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "pause-test" }),
  });
  cleanup.push(() => runtime.close());
  const lifecycle = new LifecycleGate();
  let failures = 1;
  const barrier = nativePluginPublicationBarrier({ lifecycle, runtime: () => runtime,
    refreshResources: async () => {}, rebind: async () => { if (failures-- > 0) throw new Error("first rebind failed"); },
  });
  return { runtime, lifecycle, barrier };
}
it("lets a chat observation wait out a short publication without blocking drain or replaying writes", async () => {
  const gate = new LifecycleGate();
  const pause = gate.pauseMaintenance();
  const observation = gate.waitForObservation();
  expect(gate.snapshot().active).toBe(0);
  expect(() => gate.enter("submit")).toThrow(/applying a plugin/);
  pause.release();
  await expect(observation).resolves.toBeUndefined();
  const failure = gate.pauseMaintenance();
  const waiting = gate.waitForObservation();
  gate.setMaintenanceNotice("Recovery required");
  await expect(waiting).rejects.toThrow("Recovery required");
  failure.release();
  gate.setPaused(true);
  await expect(gate.waitForObservation()).rejects.toThrow(/draining/);
});

it("retains the publication failure pause until successful retry, then admits fresh work", async () => {
  const { lifecycle, barrier } = await setup();
  await expect(barrier(async () => {})).rejects.toThrow("first rebind failed");
  expect(lifecycle.snapshot()).toEqual({ paused: true, active: 0 });
  expect(() => lifecycle.enter("must not enter")).toThrow(/couldn’t finish applying a plugin change/);
  // Changing the supervisor bit cannot clear the retained publication lease.
  lifecycle.setPaused(false);
  expect(lifecycle.accepting).toBe(false);
  await barrier(async () => { expect(lifecycle.accepting).toBe(false); });
  expect(lifecycle.accepting).toBe(true);
  const admitted = lifecycle.enter("after repaired publication"); admitted.release();
});
it("does not release a supervisor pause that predates failed publication", async () => {
  const { lifecycle, barrier } = await setup();
  lifecycle.setPaused(true);
  await expect(barrier(async () => {})).rejects.toThrow();
  await barrier(async () => {});
  expect(lifecycle.accepting).toBe(false);
  expect(() => lifecycle.assertAdmission()).toThrow(/draining/);
  lifecycle.setPaused(false);
  expect(lifecycle.accepting).toBe(true);
});
it("preserves manual drain and a separate maintenance lease applied while repair is pending", async () => {
  const { lifecycle, barrier } = await setup();
  await expect(barrier(async () => {})).rejects.toThrow();
  const otherOwner = lifecycle.pauseMaintenance();
  await barrier(async () => { lifecycle.setPaused(true); });
  expect(lifecycle.accepting).toBe(false);
  lifecycle.setPaused(false);
  expect(lifecycle.accepting).toBe(false);
  otherOwner.release(); otherOwner.release();
  expect(lifecycle.accepting).toBe(true);
});

it.each(["drains", "times out"] as const)("keeps admissions open while waiting for a publication window until work %s", async outcome => {
  const lifecycle = new LifecycleGate();
  const platform = createNativePlatformSchedules({
    row: () => undefined, assertModel: async () => { throw new Error("No model work expected"); },
    assertAdmission: () => lifecycle.assertAdmission(),
  });
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: createModels(), extensions: [platform.schedules.extension],
    policy: async () => ({ kind: "deny", revision: "publication-priority-test" }),
  });
  cleanup.push(() => runtime.close());
  runtime.bindLifecycle(platform.schedules);
  const barrier = nativePluginPublicationBarrier({ lifecycle, runtime: () => runtime, quiescence: () => platform,
    refreshResources: async () => {}, rebind: async () => {},
  });
  const admitted = lifecycle.enter("admitted chat work");
  const publish = vi.fn(async () => { expect(lifecycle.snapshot()).toEqual({ paused: true, active: 0 }); });
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  try {
    const work = barrier(publish);
    const result = outcome === "drains" ? expect(work).resolves.toBeUndefined() : expect(work).rejects.toThrow("waited 30 seconds");
    await vi.advanceTimersByTimeAsync(10_000);
    const unrelated = lifecycle.enter("message admission in another chat");
    unrelated.release();
    expect(lifecycle.accepting).toBe(true);
    expect(publish).not.toHaveBeenCalled();
    if (outcome === "drains") admitted.release();
    await vi.advanceTimersByTimeAsync(outcome === "drains" ? 50 : PUBLICATION_DRAIN_MS - 10_000);
    await result;
    expect(lifecycle.accepting).toBe(true);
    expect(publish).toHaveBeenCalledTimes(outcome === "drains" ? 1 : 0);
    expect(lifecycle.snapshot().active).toBe(outcome === "drains" ? 0 : 1);
  } finally {
    admitted.release();
    vi.useRealTimers();
  }
});


it("queues a follow-up and runs another chat before a waiting plugin publication", async () => {
  const lifecycle = new LifecycleGate(), bg = context.BACKGROUND_CONTEXT;
  const platform = createNativePlatformSchedules({ row: () => undefined, assertModel: async () => {},
    assertAdmission: () => lifecycle.assertAdmission() });
  let entered!: () => void, release!: () => void;
  const toolEntered = new Promise<void>(resolve => { entered = resolve; });
  const toolRelease = new Promise<void>(resolve => { release = resolve; });
  const hold = defineTool({ name: "hold_fixture", description: "Hold this test turn", parameters: schema.obj({}),
    async execute() { entered(); await toolRelease; return { output: [{ type: "text", text: "Released" }] }; } });
  const provider = fauxProvider({ tokensPerSecond: Infinity });
  const models = createModels(); models.setProvider(provider.provider);
  const foundation = createNativeFoundation({ role: "Publication queue fixture" });
  cleanup.push(() => foundation.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models,
    extensions: [...foundation.extensions, platform.schedules.extension, defineExtension({ name: "test.hold", tools: [hold] })],
    policy: async () => ({ kind: "allow", revision: "test" }) });
  cleanup.push(() => runtime.close());
  runtime.bindLifecycle(platform.schedules);
  const agent = { model: { provider: provider.provider.id, modelId: provider.getModel().id } };
  const first = await runtime.create("first", agent), other = await runtime.create("other", agent);
  const submit = (chat: typeof first, text: string) => lifecycle.fresh(() => chat.submit({ type: "input", content: text, whenBusy: "followUp" }, bg), "message admission");
  const barrier = nativePluginPublicationBarrier({ lifecycle, runtime: () => runtime, quiescence: () => platform,
    refreshResources: async () => {}, rebind: async () => {} });
  const publish = vi.fn(async () => {});
  provider.setResponses([fauxAssistantMessage(fauxToolCall(hold.name, {}), { stopReason: "toolUse" }),
    fauxAssistantMessage("Other reply"), fauxAssistantMessage("First reply"), fauxAssistantMessage("Follow-up reply")]);
  runtime.resume();
  const running = await submit(first, "Hold first reply");
  const bounded = context.withAbortSignal(AbortSignal.timeout(3_000), bg);
  try {
    await Promise.race([toolEntered, running.wait(bounded).then(result => { throw new Error(`Fixture turn ended before the tool: ${JSON.stringify(result)}`); })]);
    const publication = barrier(publish);
    try {
      // Let the old one-second priority pause elapse using the real scheduler.
      await new Promise(resolve => setTimeout(resolve, 1_200));
      await submit(first, "Queued behind the first reply");
      expect((await runtime.engine.snapshot(InboxDoc, first.id, bg))?.items).toMatchObject([{ mode: "followUp", content: "Queued behind the first reply" }]);
      const unrelated = await submit(other, "Reply in the other chat");
      await unrelated.wait(bounded);
      const messages = await other.entries({}, 20, undefined, bg);
      expect(JSON.stringify(messages.items)).toContain("Other reply");
      expect(publish).not.toHaveBeenCalled();
    } finally {
      release();
      await first.waitForIdle(bounded);
      await publication;
    }
    expect(publish).toHaveBeenCalledOnce();
  } finally { release(); }
});
