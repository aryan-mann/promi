import { describe, expect, it } from "vitest";
import { context, createRegistry, defineExtension, defineTask, Harness, LiveDoc, MemoryStorage, type CompactionResult, type ConversationView, type LiveState, type TaskId } from "@promi/runtime/native";
import { createModels } from "@promi/runtime/testing";
import { projectDurableConversation } from "../src/core/chats/projection.js";
import { detectPromptCacheMiss, estimateCacheMissAdditionalCost, nextPromptCacheBaseline, type PromptCacheBaseline } from "../src/core/chats/observation.js";

const ctx = context.BACKGROUND_CONTEXT;
/** Finishes at once; it only gives the failure records a real task ID. */
const Idle = defineTask<null, { phase: "idle" }, CompactionResult>({ name: "test.idle", version: 1, initial: () => ({ phase: "idle" }),
  phases: { idle: async (_task, runtime, context) => { await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: {} } }), context); } },
  abort: async (_task, runtime, context) => { await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context); } });
const usage = (input: number, cacheRead = 0, cacheWrite = 0) => ({ input, output: 50, cacheRead, cacheWrite, totalTokens: input + 50 + cacheRead + cacheWrite });
function baseline(...requests: ReturnType<typeof usage>[]) {
  return requests.reduce<PromptCacheBaseline | undefined>((previous, request) => nextPromptCacheBaseline(previous, request), undefined);
}

describe("prompt cache misses", () => {
  it("reports tokens the previous request had cached but this one re-read uncached", () => {
    expect(detectPromptCacheMiss(baseline(usage(100, 0, 12_000)), usage(12_400))).toBe(12_100);
  });
  it("ignores the first request, cache hits, small misses and providers that never report caching", () => {
    expect(detectPromptCacheMiss(undefined, usage(12_000))).toBeUndefined();
    expect(detectPromptCacheMiss(baseline(usage(100, 0, 12_000)), usage(200, 12_100))).toBeUndefined();
    expect(detectPromptCacheMiss(baseline(usage(100, 0, 900)), usage(1_000))).toBeUndefined();
    expect(detectPromptCacheMiss(baseline(usage(12_000), usage(13_000)), usage(14_000))).toBeUndefined();
  });
  it("prices the miss at the difference between input and cache-read rates", () => {
    expect(estimateCacheMissAdditionalCost({ input: 5, cacheRead: 0.5 }, 87_000)).toBeCloseTo(0.3915);
    expect(estimateCacheMissAdditionalCost(undefined, 87_000)).toBe(0);
  });
});

describe("durable chat projection", () => {
  const metadata = { id: "chat", title: "Chat", cwd: "/w", createdAt: 1, updatedAt: 2 };
  /** A committed `pi.live` document read back through a real conversation watch. */
  async function view(change: (live: Pick<LiveState, "runFailure" | "compactionFailure">, task: TaskId<CompactionResult>) => void): Promise<ConversationView> {
    const registry = createRegistry(); registry.install(defineExtension({ name: "test.idle", tasks: [Idle] }));
    const harness = await Harness.open(new MemoryStorage(), { registry, models: createModels() }, ctx);
    try {
      const conversation = await harness.root(ctx);
      await conversation.commit(async tx => {
        const task = await tx.createTask(Idle, null, { ownership: { kind: "conversation" }, conversationId: conversation.id });
        change(await tx.doc(LiveDoc, conversation.id), task);
      }, ctx);
      const watch = await conversation.watch(ctx);
      const value = watch.value; await watch.stop();
      return value;
    } finally { await harness.close(ctx); }
  }

  it("carries a bounded run failure and compaction failure to the renderer", async () => {
    const snapshot = projectDurableConversation(await view((live, taskId) => {
      live.runFailure = { taskId, inputs: [], reason: "model_error", detail: "x".repeat(3_000) };
      live.compactionFailure = { taskId, trigger: "threshold", error: "Summary model refused" };
    }), metadata, 1);
    expect(snapshot.runFailure).toEqual({ reason: "model_error", detail: "x".repeat(2_000) });
    expect(snapshot.compactionFailure).toEqual({ trigger: "threshold", error: "Summary model refused" });
  });
  it("omits failures that are absent or have no message", async () => {
    const snapshot = projectDurableConversation(await view((live, taskId) => { live.compactionFailure = { taskId, trigger: "manual", error: "" }; }), metadata, 1);
    expect(snapshot.runFailure).toBeUndefined();
    expect(snapshot.compactionFailure).toBeUndefined();
  });
});
