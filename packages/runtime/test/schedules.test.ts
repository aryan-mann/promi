import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool, MemoryStorage, type Harness, type SetTimer, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import { PromiRuntime } from "../src/runtime";
import { createSchedules, Schedules, type HostCheck, type Schedule } from "../src/schedules";

/** Actual Harness timer seam; no replacement scheduler/runtime or fake collaborator cast. */
class Clock {
  time = 1700000000000;
  private timers = new Set<{ at: number; callback: () => void }>();
  now = () => this.time;
  setTimer: SetTimer = (callback, delay, options) => {
    // Background timers are unrefed, not disabled; advance must still fire them.
    void options;
    const timer = { at: this.time + delay, callback };
    this.timers.add(timer); return () => { this.timers.delete(timer); };
  };
  advance(ms: number) {
    this.time += ms;
    for (const timer of [...this.timers]) if (timer.at <= this.time) { this.timers.delete(timer); timer.callback(); }
  }
}
function models(steps: FauxResponseStep[]) {
  const provider = fauxProvider({ tokensPerSecond: Infinity }); provider.setResponses(steps);
  const models = createModels(); models.setProvider(provider.provider); return models;
}
async function open(storage: Parameters<typeof Harness.open>[0], clock: Clock, steps: FauxResponseStep[], options: Parameters<typeof createSchedules>[0] = {}, extensions: Parameters<typeof PromiRuntime.open>[1]["extensions"] = []) {
  const schedules = createSchedules(options);
  const runtime = await PromiRuntime.open(storage, {
    extensions: [...extensions, schedules.extension], policy: () => ({ kind: "allow", revision: "test" }),
    models: models(steps), now: clock.now, setTimer: clock.setTimer,
    settings: { retry: { maxRetries: 0 }, compaction: { enabled: false } },
  });
  runtime.bindLifecycle(schedules); // before create, submit, resume, or wait
  return { runtime, schedules };
}
const spec = (clock: Clock, overrides: Partial<Extract<Schedule, { kind: "once" }>> = {}): Schedule => ({ kind: "once", requestId: "return-one", title: "Check build", reminder: "Review the build result", at: clock.now() + 10000, ...overrides });
async function sleeping(engine: Harness, id: TaskId<null>, at?: number) {
  await expect.poll(async () => (await engine.inspect(context)).tasks.find((task) => task.record.id === id)?.state).toMatchObject({ kind: "sleeping", ...(at === undefined ? {} : { until: at }) });
}
function gate() {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const done = new Promise<void>((resolve) => { release = resolve; });
  const tool = defineTool({ name: "held_work", description: "Cancellation-aware test capability", replay: "safe", parameters: obj({}),
    async execute(_args, _api, ctx) {
      entered();
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(new Error("aborted"));
        ctx.abortSignal?.addEventListener("abort", abort, { once: true });
        void done.then(() => { ctx.abortSignal?.removeEventListener("abort", abort); resolve(); });
        if (ctx.abortSignal?.aborted) abort();
      });
      return {};
    },
  });
  return { started, release, extension: defineExtension({ name: "test.held", tools: [tool] }) };
}
const heldResponse = () => fauxAssistantMessage(fauxToolCall("held_work", {}), { stopReason: "toolUse" });

describe("native scheduled return ownership", () => {
  it("SQLite close/reopen, ordinary Stop survival, immutable creation, atomic receipt and no second admission on resume", async () => {
    const directory = await mkdtemp(join(tmpdir(), "promi-schedules-"));
    const file = join(directory, "session.sqlite"), clock = new Clock();
    const first = await open(await openNodeSqliteStorage(file), clock, []);
    try {
      const chat = await first.runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
      const request = spec(clock);
      const id = await first.schedules.schedule(chat.id, request);
      expect(await first.schedules.schedule(chat.id, request)).toBe(id);
      await expect(first.schedules.schedule(chat.id, { ...request, reminder: "Different intent" })).rejects.toThrow("conflict");
      await sleeping(first.runtime.engine, id, request.at);
      await first.runtime.stop("owner");
      await sleeping(first.runtime.engine, id, request.at);
      await first.runtime.close();
      const second = await open(await openNodeSqliteStorage(file), clock, [fauxAssistantMessage("Build reviewed")]);
      try {
        const owner = await second.runtime.conversation("owner");
        expect(await second.schedules.schedule(owner.id, request)).toBe(id);
        clock.advance(10000); second.runtime.resume();
        expect((await second.runtime.engine.waitForTask(id, context)).state.outcome.status).toBe("completed");
        const receipt = (await second.schedules.list(owner.id))[0]?.last;
        expect(receipt).toBeDefined();
        await (await second.runtime.engine.submission(receipt!.submission, context))!.wait(context);
        await owner.waitForIdle(context);
        const returns = (await owner.entries({}, 100, undefined, context)).items.filter((entry) => entry.kind === "promi.scheduled-return");
        expect(returns).toHaveLength(1);
        expect(returns[0]?.data).toMatchObject({ source: "scheduled-return", requestId: request.requestId, title: request.title });
        await second.runtime.close();
        const third = await open(await openNodeSqliteStorage(file), clock, []);
        try {
          third.runtime.resume();
          const again = await third.runtime.conversation("owner");
          expect(await third.schedules.schedule(again.id, request)).toBe(id);
          await again.waitForIdle(context);
          expect((await third.schedules.list(again.id))[0]?.last?.submission).toBe(receipt!.submission);
          expect((await again.entries({}, 100, undefined, context)).items.filter((entry) => entry.kind === "promi.scheduled-return")).toHaveLength(1);
        } finally { await third.runtime.close(); }
      } finally { await second.runtime.close(); }
    } finally { await first.runtime.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("explicit cancellation fences sleeping work and rejects another owner's cancellation", async () => {
    const clock = new Clock(), { runtime, schedules } = await open(new MemoryStorage(), clock, []);
    try {
      const owner = await runtime.create("owner"), other = await runtime.create("other");
      const request = spec(clock), id = await schedules.schedule(owner.id, request);
      await sleeping(runtime.engine, id);
      await expect(schedules.cancel(other.id, request.requestId)).rejects.toThrow("Unknown schedule");
      await schedules.cancel(owner.id, request.requestId);
      clock.advance(100000); runtime.resume();
      expect((await runtime.engine.waitForTask(id, context)).state.outcome.status).toBe("aborted");
      expect((await schedules.list(owner.id))[0]?.last).toBeUndefined();
      expect(await schedules.schedule(owner.id, request)).toBe(id); // tombstone is retained
      expect((await owner.entries({}, 100, undefined, context)).items).toEqual([]);
    } finally { await runtime.close(); }
  });

  it("reopens between the committed cancellation fence and abortTask without rerunning its check", async () => {
    const directory = await mkdtemp(join(tmpdir(), "promi-schedule-cancel-"));
    const file = join(directory, "session.sqlite"), clock = new Clock();
    let calls = 0;
    const checks = { ready: { version: "v1", replay: "safe" as const, async run() { calls++; return true; } } };
    const first = await open(await openNodeSqliteStorage(file), clock, [], { checks });
    try {
      const owner = await first.runtime.create("owner");
      const request: Schedule = { ...spec(clock), kind: "until", everyMs: 300000, maxChecks: 2,
        timeoutMs: 1000, check: "ready", version: "v1", args: {} };
      const id = await first.schedules.schedule(owner.id, request);
      await sleeping(first.runtime.engine, id);
      // Actual first transaction of cancel; intentionally stop before its abortTask step.
      await first.runtime.engine.commit(async (tx) => {
        (await tx.doc(Schedules, owner.id)).items[0]!.cancelled = true;
      }, context);
      await first.runtime.close();
      const second = await open(await openNodeSqliteStorage(file), clock, [], { checks });
      try {
        clock.advance(10000); second.runtime.resume();
        expect((await second.runtime.engine.waitForTask(id, context)).state.outcome.status).toBe("aborted");
        expect(calls).toBe(0);
        expect((await second.schedules.list(owner.id))[0]?.last).toBeUndefined();
      } finally { await second.runtime.close(); }
    } finally { await first.runtime.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it("rejects unknown, oversized and deeply nested schedule payloads before native admission", async () => {
    const clock = new Clock(), { runtime, schedules } = await open(new MemoryStorage(), clock, []);
    try {
      const owner = await runtime.create("owner");
      const extra = spec(clock); Reflect.set(extra, "unexpected", "rejected");
      await expect(schedules.schedule(owner.id, extra)).rejects.toThrow("Unknown schedule field");
      await expect(schedules.schedule(owner.id, { ...spec(clock), reminder: "x".repeat(40000) })).rejects.toThrow("character limit");
      let args: import("@earendil-works/chord/json").JsonValue = null;
      for (let depth = 0; depth < 66; depth++) args = { next: args };
      await expect(schedules.schedule(owner.id, { ...spec(clock), kind: "until", everyMs: 300000,
        check: "ready", version: "v1", args, timeoutMs: 1000, maxChecks: 2 })).rejects.toThrow("nesting limit");
      expect(await schedules.list(owner.id)).toEqual([]);
      expect((await runtime.engine.inspect(context)).tasks).toEqual([]);
    } finally { await runtime.close(); }
  });

  it("repeating work waits for its prior answer plus idle, skips missed periods, and cancelling cannot undo accepted work", async () => {
    const clock = new Clock(), work = gate();
    const { runtime, schedules } = await open(new MemoryStorage(), clock, [heldResponse(), fauxAssistantMessage("Complete")], {}, [work.extension]);
    try {
      const owner = await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
      const request: Schedule = { ...spec(clock), kind: "repeat", everyMs: 1000 };
      const id = await schedules.schedule(owner.id, request);
      await sleeping(runtime.engine, id); clock.advance(10000); await work.started;
      await sleeping(runtime.engine, id);
      const receipt = (await schedules.list(owner.id))[0]!.last!;
      clock.advance(20000); await sleeping(runtime.engine, id, clock.now() + 5000);
      expect((await schedules.list(owner.id))[0]?.last?.submission).toBe(receipt.submission);
      work.release();
      await (await runtime.engine.submission(receipt.submission, context))!.wait(context); await owner.waitForIdle(context);
      clock.advance(5000); await sleeping(runtime.engine, id, clock.now() + 1000);
      expect((await owner.entries({}, 100, undefined, context)).items.filter((entry) => entry.kind === "promi.scheduled-return")).toHaveLength(1);
      await schedules.cancel(owner.id, request.requestId);
      expect((await (await runtime.engine.submission(receipt.submission, context))!.status(context)).status).toBe("done");
    } finally { work.release(); await runtime.close(); }
  });

  it("bounds failed settlement without cancelling the accepted run", async () => {
    const clock = new Clock(), work = gate();
    const { runtime, schedules } = await open(new MemoryStorage(), clock, [heldResponse(), fauxAssistantMessage("Still completes")], { settlementTimeoutMs: 1000 }, [work.extension]);
    try {
      const owner = await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
      const request: Schedule = { ...spec(clock), kind: "repeat", everyMs: 1000 };
      const id = await schedules.schedule(owner.id, request);
      await sleeping(runtime.engine, id); clock.advance(10000); await work.started; await sleeping(runtime.engine, id);
      const receipt = (await schedules.list(owner.id))[0]!.last!;
      clock.advance(1000);
      expect((await runtime.engine.waitForTask(id, context)).state.outcome.status).toBe("failed");
      await schedules.cancel(owner.id, request.requestId);
      expect((await (await runtime.engine.submission(receipt.submission, context))!.status(context)).status).toBe("placed");
      work.release(); await (await runtime.engine.submission(receipt.submission, context))!.wait(context);
    } finally { work.release(); await runtime.close(); }
  });

  it("until cancellation aborts active callback and prevents completion admission", async () => {
    const clock = new Clock();
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const check: HostCheck = { version: "v1", replay: "safe", async run(_args, _ctx, signal) {
      entered();
      await new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve(), { once: true }); if (signal.aborted) resolve(); });
      return true; // deliberately stale result must lose cancellation fence
    } };
    const { runtime, schedules } = await open(new MemoryStorage(), clock, [], { checks: { ready: check } });
    try {
      const owner = await runtime.create("owner");
      const request: Schedule = { ...spec(clock), kind: "until", everyMs: 300000, maxChecks: 2, timeoutMs: 1000, check: "ready", version: "v1", args: {} };
      const id = await schedules.schedule(owner.id, request);
      await sleeping(runtime.engine, id); clock.advance(10000); await started;
      await schedules.cancel(owner.id, request.requestId);
      expect((await runtime.engine.waitForTask(id, context)).state.outcome.status).toBe("aborted");
      expect((await schedules.list(owner.id))[0]?.last).toBeUndefined();
    } finally { await runtime.close(); }
  });

  it("until persists counted checks and emits exactly one completion", async () => {
    const clock = new Clock(); let count = 0;
    const check: HostCheck = { version: "v1", replay: "safe", async run() { return ++count === 2 ? { progress: 1, note: "Observed" } : 0.4; } };
    const { runtime, schedules } = await open(new MemoryStorage(), clock, [fauxAssistantMessage("Ready")], { checks: { ready: check } });
    try {
      const owner = await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
      const request: Schedule = { ...spec(clock), kind: "until", everyMs: 300000, maxChecks: 2, timeoutMs: 1000, check: "ready", version: "v1", args: {} };
      const id = await schedules.schedule(owner.id, request);
      await sleeping(runtime.engine, id); clock.advance(10000);
      await sleeping(runtime.engine, id, request.at + 300000);
      expect(count).toBe(1); clock.advance(300000);
      await runtime.engine.waitForTask(id, context);
      const receipt = (await schedules.list(owner.id))[0]!.last!;
      expect(receipt.result).toMatchObject({ status: "matched", checks: 2, errors: 0, progress: 1, note: "Observed" });
      await (await runtime.engine.submission(receipt.submission, context))!.wait(context);
      runtime.resume(); clock.advance(900000); await owner.waitForIdle(context);
      expect(count).toBe(2);
      expect((await owner.entries({}, 100, undefined, context)).items.filter((entry) => entry.kind === "promi.scheduled-return")).toHaveLength(1);
    } finally { await runtime.close(); }
  });

  it("native child sleeper bounds a cooperative until callback and admits one error outcome", async () => {
    const clock = new Clock(); let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const check: HostCheck = { version: "v1", replay: "safe", async run(_args, _ctx, signal) {
      entered();
      await new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve(), { once: true }); if (signal.aborted) resolve(); });
      return true;
    } };
    const { runtime, schedules } = await open(new MemoryStorage(), clock, [fauxAssistantMessage("Deadline noted")], { checks: { ready: check } });
    try {
      const owner = await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
      const request: Schedule = { ...spec(clock), kind: "until", everyMs: 300000, maxChecks: 1, timeoutMs: 1000, check: "ready", version: "v1", args: {} };
      const id = await schedules.schedule(owner.id, request);
      await sleeping(runtime.engine, id); clock.advance(10000); await started;
      await expect.poll(async () => (await runtime.engine.inspect(context)).tasks.some((task) => task.record.kind === "promi.schedule-sleep" && task.state.kind === "sleeping")).toBe(true);
      clock.advance(1000);
      await runtime.engine.waitForTask(id, context);
      expect((await schedules.list(owner.id))[0]?.last?.result).toMatchObject({ status: "check_failed", checks: 1, errors: 1, note: "Check deadline exceeded" });
    } finally { await runtime.close(); }
  });

});
