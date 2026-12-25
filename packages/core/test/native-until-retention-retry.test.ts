// UNRUN. Actual SQLite/native scheduler/Claims/lease/private owners/Models/QuickJS.
// Pauses forward real methods/observations unchanged; no synthetic authority.
// No HTTP/provider responses, no inference, no private dependency-transfer claim.
import { describe, expect, it, vi } from "vitest";
import { UntilCalls, NestedCallDoc, occurrenceKey } from "@promi/runtime/native";
import { NativeUntilTaskAuthority } from "../src/core/scheduling/until-task-authority.js";
import { fixture, gate, bg, code } from "./native-until-task-authority.fixture.js";
const zero = { checks: 0, pendingChecks: 0, tasks: 0, pendingTasks: 0, operations: 0, observers: 0 };
const reached = async (g: ReturnType<typeof gate>) => { await expect.poll(() => g.done, { timeout: 15000 }).toBe(true); };

describe("native until active retention / genuine preparation retry (UNRUN)", () => {
  // Exercise reuse on every relevant edit; separately cross the historical lifetime limit.
  async function checkReuse(count: number) {
    const f = await fixture(false, undefined, { maxActiveChecks: 1, maxActiveTasks: 2 });
    try {
      f.release.resolve(); f.start();
      expect(await f.waitCheck()).toMatchObject({ checks: 1, errors: 0 });
      await expect.poll(() => f.authority.retainedCounts(), { interval: 10 }).toEqual(zero); await f.cancel(f.task);
      // Clear transparent spy result Promises too: the fixture must not itself
      // keep a historical list of full handles while measuring owner retention.
      f.acquisition.mockClear(); f.lease.mockClear();
      for (let i = 1; i < count; i++) {
        const id = await f.scheduleNext(`lifetime-${i}`); f.tick();
        expect(await f.waitCheck(id)).toMatchObject({ checks: 1, errors: 0 });
        await expect.poll(() => f.authority.retainedCounts(), { interval: 10 }).toEqual(zero);
        await f.cancel(id); // no second check/delivery as the fake clock advances
        f.acquisition.mockClear(); f.lease.mockClear();
      }
      expect(f.stats()).toEqual({ markers: 0, inferenceChecks: 0, executes: count, hooks: count });
      expect(f.leaseCount()).toBe(count); expect(f.authority.retainedCounts()).toEqual(zero);
      // Original disposed handles remain denied; the bound factory can admit a new preparation.
      expect(f.until.productExecutionReady).toBe(true);
    } finally { await f.close(); }
  }
  it("releases and reuses single-check capacity after each completed lifetime", () => checkReuse(3), 15000);
  it("reclaims all captures after >1000 successful genuine check lifetimes, without a lifetime issuance cap",
    { tags: ["stress"], timeout: 600000 }, () => checkReuse(1001));

  it.each(["check", "task"] as const)("bounds active %s captures, refuses only overlapping work, and reclaims capacity on drain", async kind => {
    const f = await fixture(false, undefined, kind === "check" ? { maxActiveChecks: 1, maxActiveTasks: 2 } : { maxActiveChecks: 2, maxActiveTasks: 2 });
    try {
      f.start(); await f.waitHook();
      expect(f.authority.retainedCounts()).toMatchObject({ checks: 1, tasks: 2 });
      const overlapping = await f.scheduleNext("overlapping"); f.tick();
      expect(await f.waitCheck(overlapping)).toMatchObject({ checks: 1, errors: 1 });
      expect(f.stats()).toEqual({ markers: 0, inferenceChecks: 0, executes: 1, hooks: 1 });
      await expect.poll(() => f.authority.retainedCounts().checks).toBe(1);
      expect(f.authority.retainedCounts().tasks).toBeLessThanOrEqual(2);
      expect(f.leaseCount()).toBe(kind === "check" ? 1 : 2);
      await f.cancel(overlapping);
      expect(await f.settled()).toMatchObject({ checks: 1, errors: 0 });
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      const next = await f.scheduleNext("after-drain"); f.tick();
      expect(await f.waitCheck(next)).toMatchObject({ checks: 1, errors: 0 });
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      expect(f.stats()).toMatchObject({ markers: 0, executes: 2, hooks: 2 });
    } finally { await f.close(); }
  }, 120000);

  it("persists failed original preparation identity BEFORE registry admission; restored source/new issuer cannot rebaseline it", async () => {
    const f = await fixture(), failed = gate(), forward = gate(); let replacement: NativeUntilTaskAuthority | undefined;
    f.control.failedOpen = async () => { failed.resolve(); await forward.promise; };
    try {
      // A genuine registry removal, not a throwing fake lease/reader/owner.
      f.runtime.uninstall(f.adapter); f.start();
      await reached(failed);
      const s = structuredClone(f.scope());
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      expect(f.leaseCount()).toBe(0); f.runtime.install(f.adapter);
      // SAME actual native timer is still the check checkpoint: the scheduler is
      // paused forwarding the first actual failure, not on a fabricated HostCheck.
      await expect(f.openOriginal(s, bg, new AbortController().signal)).rejects.toThrow();
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      replacement = new NativeUntilTaskAuthority({ runtime: f.runtime, schedules: f.schedules, privateAuthority: f.privateAuthority,
        tools: ["audited_read"], registrations: [{ extension: f.until.extension, tool: f.until.extension.tools![0]! }, { extension: f.adapter, tool: f.adapter.tools![0]! }] });
      await expect(replacement.open(s, bg, new AbortController().signal)).rejects.toThrow();
      await expect.poll(() => replacement!.retainedCounts()).toEqual(zero);
      expect(f.leaseCount()).toBe(0);
      const cp = await f.checkpoint(); expect(cp).toMatchObject({ phase: "check", checks: 0, errors: 0, timer: f.preparations[0]!.timer });
      forward.resolve(); expect(await f.settled()).toMatchObject({ checks: 1, errors: 1 });
    } finally { forward.resolve(); replacement?.close(); await f.close(); }
  }, 120000);

  it("does not reopen a disposed successful opening while the SAME native preparation remains in check", async () => {
    const f = await fixture(), before = gate(), forward = gate();
    f.control.beforeRun = async () => { before.resolve(); await forward.promise; };
    try {
      f.start(); await reached(before); expect(f.leaseCount()).toBe(1);
      const s = structuredClone(f.scope()), original = f.handle(); original.dispose();
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      await expect(f.openOriginal(s, bg, new AbortController().signal)).rejects.toThrow();
      await expect(original.run(code)).rejects.toThrow();
      expect(f.leaseCount()).toBe(1);
      expect((await f.runtime.engine.snapshot(UntilCalls, s.taskId, occurrenceKey(s), bg))?.task).toBeUndefined();
      expect((await f.runtime.engine.snapshot(NestedCallDoc, s.taskId, occurrenceKey(s), bg))?.taskId).toBeUndefined();
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      forward.resolve(); expect(await f.settled()).toMatchObject({ checks: 1, errors: 1 });
      expect(f.stats().executes).toBe(0);
    } finally { forward.resolve(); await f.close(); }
  }, 120000);

  it.each(["lease-acquisition", "before-root"] as const)("actual forkProduct at %s causes nominal prepare retry with unchanged counters, a fresh native timer, and no old VM admission", async point => {
    const f = await fixture(), paused = gate(), forward = gate(); let first = true;
    const pauseFirst = async () => { if (first) { first = false; paused.resolve(); await forward.promise; } };
    if (point === "lease-acquisition") f.control.beforeLease = pauseFirst; else f.control.beforeRun = pauseFirst;
    try {
      f.start(); await reached(paused);
      const s = structuredClone(f.scope()), old = f.preparations[0]!;
      expect(old).toMatchObject({ checks: 0, errors: 0 });
      const timerRecord = (await f.runtime.engine.inspect(bg)).tasks.find(t => t.record.id === old.timer && t.record.kind === "promi.schedule-sleep" && t.record.owner === s.taskId);
      if (!timerRecord) throw new Error("Actual original native preparation timer is missing");
      const oldTimerId = timerRecord.record.id; // genuine branded native record, not a supplied number
      expect((await f.runtime.engine.snapshot(UntilCalls, s.taskId, occurrenceKey(s), bg))?.task).toBeUndefined();
      expect((await f.runtime.engine.snapshot(NestedCallDoc, s.taskId, occurrenceKey(s), bg))?.taskId).toBeUndefined();
      expect(f.stats().executes).toBe(0);
      const nextTarget = await f.replace();
      if (point === "before-root") {
        // Reopening the SAME consumed timer is a refusal, not renewal. Only the
        // ORIGINAL bound run may report the proven nominal preparation change.
        await expect(f.openOriginal(s, bg, new AbortController().signal)).rejects.toThrow();
        expect(f.leaseCount()).toBe(1);
      }
      forward.resolve(); await f.waitHook();
      expect(f.preparations).toHaveLength(2);
      const fresh = f.preparations[1]!;
      expect(fresh.timer).not.toBe(old.timer); expect(fresh.deadline).toBe(old.deadline); // clock was NOT advanced
      expect(fresh).toMatchObject({ checks: 0, errors: 0 });
      expect((await f.runtime.engine.getTask(oldTimerId, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
      expect(f.handle().accepted.selectedConversationId).toBe(nextTarget.id);
      const index = await f.runtime.engine.snapshot(UntilCalls, s.taskId, occurrenceKey(s), bg);
      expect(index?.accepted?.selectedConversationId).toBe(nextTarget.id); expect(index?.task).toBeDefined();
      expect(f.leaseCount()).toBe(2); expect(f.stats().executes).toBe(1);
      expect(await f.settled()).toMatchObject({ checks: 1, errors: 0 });
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
    } finally { forward.resolve(); await f.close(); }
  }, 120000);

  it("selection replacement AFTER accepted indexed root never retries or allocates another lease/timer for that check", async () => {
    const f = await fixture(); try {
      f.start(); await f.waitHook(); const s = structuredClone(f.scope());
      const accepted = (await f.runtime.engine.snapshot(UntilCalls, s.taskId, occurrenceKey(s), bg))!;
      expect(accepted.task).toBeDefined(); await f.replace();
      expect(await f.settled()).toMatchObject({ checks: 1, errors: 1 });
      expect(f.preparations).toHaveLength(1); expect(f.leaseCount()).toBe(1);
      const unchanged = await f.runtime.engine.snapshot(UntilCalls, s.taskId, occurrenceKey(s), bg);
      expect(unchanged?.task).toBe(accepted.task); expect(unchanged?.accepted).toEqual(accepted.accepted);
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
    } finally { await f.close(); }
  }, 120000);

  it("retains pending task attachment only until genuine late handle drains, including already-aborted owner race", async () => {
    const f = await fixture(), attached = gate(), forward = gate(); let stopped = false;
    const observe = f.runtime.engine.observeTaskGraph.bind(f.runtime.engine);
    const spy = vi.spyOn(f.runtime.engine, "observeTaskGraph").mockImplementation(async (observer, ctx) => {
      const actual = await observe(observer, ctx);
      if (!stopped && f.authority.retainedCounts().pendingTasks > 0) { stopped = true; attached.resolve(); await forward.promise; }
      return actual; // the genuine attachment, never a fake observation
    });
    try {
      f.start(); await reached(attached);
      expect(f.authority.retainedCounts().pendingTasks).toBe(1);
      const graph = (await f.runtime.engine.inspect(bg)).tasks;
      const root = graph.find(t => t.record.kind === "pi.tool" && t.record.owner === f.task);
      if (!root) throw new Error("Actual indexed root not present");
      const abort = f.runtime.engine.abortTask(root.record.id, bg); void abort.catch(() => undefined);
      await expect.poll(async () => (await f.runtime.engine.getTask(root.record.id, bg))?.abortRequested).toBe(true);
      expect(f.authority.retainedCounts().pendingTasks).toBe(1); // not falsely reclaimed before late detach
      forward.resolve(); await abort;
      expect(await f.settled()).toMatchObject({ checks: 1, errors: 1 });
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      expect(() => f.privateAuthority.assertTask(root.record.id)).toThrow();
    } finally { forward.resolve(); spy.mockRestore(); await f.close(); }
  }, 120000);
});
