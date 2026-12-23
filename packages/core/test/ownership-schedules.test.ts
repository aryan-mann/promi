import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createSchedules, PromiRuntime, Schedules, type HostCheck } from "@promi/runtime";
import { context, createScheduledToolBridge, readUntilAttemptTx, scheduleMaintenancePending, type ConversationId, type TaskId } from "@promi/runtime/native";
import { createModels } from "@promi/runtime/models";
import { openNodeSqliteStorage } from "@promi/runtime/node";
import { SessionStore } from "../src/core/chats/session-store.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { nativeScheduleProduct, NativeScheduleView } from "../src/core/scheduling/schedule-view.js";
import { forkProduct, hash, ProductChat, rowIdentity } from "../src/core/system/product-tools/state.js";
import { AutomationManager, type AutomationRunner } from "../src/features/automations/manager.js";
import { AutomationStore } from "../src/features/automations/store.js";

const bg = context.BACKGROUND_CONTEXT;
const scratch = () => mkdtempSync(join(tmpdir(), "promi-ownership-schedules-"));

// Real persisted Pi tasks, product branches and call indexes. The probe only
// exercises admission and recovery; no provider or evaluator is installed.
describe("conditional return recovery", () => {
  it.each(["empty", "admitted", "disarmed"])("recovers a check with %s native evidence", async state => {
    const admitted = state === "admitted";
    const disarmed = state === "disarmed";
    const dir = scratch();
    const store = SessionStore.load(join(dir, "product.sqlite"));
    let now = 1_800_000_000_000;
    const row = { id: "chat", kind: "chat" as const, title: "chat", sessionFile: "", createdAt: now, updatedAt: now };
    store.upsert(row);
    const identity = rowIdentity(row);
    const seen: (ConversationId | undefined)[] = [];
    let entered = false, parkDelivery = false;
    let timer: TaskId | undefined;
    let release!: () => void;
    const cleanup = new Promise<void>(resolve => { release = resolve; });
    async function open() {
      const product = nativeScheduleProduct({ row: id => store.get(id),
        assertAdmission() { if (parkDelivery) scheduleMaintenancePending(); },
        assertRetained() {}, async assertModel() {},
      });
      const bridge = createScheduledToolBridge({ restricted: true });
      const probe: HostCheck = { version: "1", replay: "safe", async run(_args, ctx, signal, scope) {
        seen.push(scope.targetConversationId);
        if (seen.length === 1) {
          if (admitted) await bridge.admit(scope, "codemode_check", { code: "return true" }, ctx);
          timer = await runtime.engine.commit(async tx => (await readUntilAttemptTx(tx, scope)).timer, bg);
          entered = true;
          if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
          if (disarmed) await cleanup;
          signal.throwIfAborted();
        }
        return true;
      } };
      const schedules = createSchedules({ product, checks: { probe } });
      const runtime = await PromiRuntime.open(await openNodeSqliteStorage(join(dir, "native.sqlite")), {
        extensions: [schedules.extension], models: createModels(), now: () => now,
        policy: () => ({ kind: "deny", revision: "test" }),
      });
      runtime.bindLifecycle(schedules); bridge.bindSchedules(schedules); runtime.bindLifecycle(bridge);
      return { runtime, schedules };
    }
    let f = await open();
    try {
      const source = await f.runtime.create(row.id);
      await source.commit(async tx => Object.assign(await tx.doc(ProductChat, source.id), {
        phase: "ready", publicId: row.id, rowIdentity: identity,
      }), bg);
      const task = await f.schedules.schedule(source.id, { kind: "until", requestId: "probe", title: "Check", reminder: "Check",
        at: now + 10_000, everyMs: 300_000, maxChecks: 1, timeoutMs: 60_000, check: "probe", version: "1", args: {} });
      const replace = (revision: number) => forkProduct(f.runtime, row.id, identity, {
        publicId: row.id, rowIdentity: identity, replace: true, creation: hash({ revision }),
      });
      // The check and its owned timer stay on the original branch.
      const first = await replace(1);
      now += 10_000; f.runtime.resume();
      await expect.poll(() => entered).toBe(true);
      const current = disarmed ? first : await replace(2);
      if (disarmed) {
        // Stop between the durable timer abort and the parent's next commit.
        await f.runtime.engine.abortTask(timer!, bg);
        expect((await f.runtime.engine.waitForTask(timer!, bg)).state.outcome.status).toBe("aborted");
      }
      const closing = f.runtime.close();
      release();
      await closing;
      parkDelivery = disarmed;
      f = await open();
      expect((await f.runtime.engine.getTask(task, bg))?.state.checkpoint).toMatchObject({ phase: "check", checks: 0 });
      f.runtime.resume();
      if (disarmed) {
        const view = await NativeScheduleView.open(f.runtime.engine, f.schedules, id => store.get(id), () => { throw new Error("Projection failed"); });
        try {
          await expect.poll(async () => (await f.runtime.engine.getTask(task, bg))?.state.status).toBe("sleeping");
          await view.refresh();
          expect(view.list(row.id).waits).toMatchObject([{ status: "delivering", poll: { checkCount: 1 } }]);
          expect(seen).toEqual([first.id]);
        } finally { await view.close(); }
        parkDelivery = false; now += 1000; f.runtime.resume();
      }
      const end = await f.runtime.engine.waitForTask(task, bg);
      expect(end.state.outcome.status).toBe(admitted ? "faulted" : "completed");
      expect(seen).toEqual(admitted || disarmed ? [first.id] : [first.id, current.id]);
      const [receipt] = await f.schedules.list(source.id);
      if (admitted) expect(receipt?.last).toBeUndefined();
      else expect(receipt?.last).toMatchObject({ target: current.id, result: { checks: 1, status: disarmed ? "check_failed" : "matched" } });
    } finally {
      release(); await f.runtime.close(); store.close(); rmSync(dir, { recursive: true, force: true });
    }
  });

  it("won't project, deliver or cancel by a receipt whose request points to another task", async () => {
    const dir = scratch();
    const row = { id: "chat", kind: "chat", createdAt: Date.now() };
    const product = nativeScheduleProduct({ row: () => row, assertAdmission() {}, async assertModel() {} });
    const schedules = createSchedules({ product });
    const runtime = await PromiRuntime.open(await openNodeSqliteStorage(join(dir, "native.sqlite")), {
      extensions: [schedules.extension], models: createModels(), policy: () => ({ kind: "deny", revision: "test" }),
    });
    runtime.bindLifecycle(schedules);
    const view = await NativeScheduleView.open(runtime.engine, schedules, () => row, () => { throw new Error("Projection failed"); });
    try {
      const chat = await runtime.create(row.id);
      await chat.commit(async tx => Object.assign(await tx.doc(ProductChat, chat.id), {
        phase: "ready", publicId: row.id, rowIdentity: rowIdentity(row),
      }), bg);
      const add = (requestId: string) => schedules.schedule(chat.id, { kind: "once", requestId, title: "Return", reminder: "Review", at: Date.now() + 60_000 });
      const first = await add("first"), other = await add("other");
      const binding = await chat.commit(async tx => {
        const item = (await tx.doc(Schedules, chat.id)).items[0]!;
        item.requestId = "other";
        return { ...item.binding! };
      }, bg);
      await view.refresh();
      expect(view.list(row.id).waits.map(wait => wait.id)).toEqual([`deferred:${other}`]);
      await expect(chat.commit(tx => product.resolve(tx, binding, first, "deliver"), bg)).rejects.toThrow("binding");
      await expect(view.cancel(row.id, `deferred:${first}`)).rejects.toThrow("Invalid schedule root");
      expect((await schedules.list(chat.id)).map(item => item.cancelled)).toEqual([false, false]);
      await chat.commit(async tx => {
        const item = (await tx.doc(Schedules, chat.id)).items[0]!;
        item.requestId = "first";
        item.cancelled = true; // first cancellation committed only its fence
      }, bg);
      expect((await view.cancel(row.id, `deferred:${first}`)).cancelled).toBe(false);
      expect((await runtime.engine.getTask(first, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
      expect((await runtime.engine.getTask(other, bg))?.state.status).not.toBe("terminal");
      await view.cancelAll(row.id, rowIdentity(row));
      for (const task of [first, other]) expect((await runtime.engine.waitForTask(task, bg)).state.outcome.status).toBe("aborted");
    } finally {
      await view.close(); await runtime.close(); rmSync(dir, { recursive: true, force: true });
    }
  });
});

const definition = { name: "Morning", enabled: true, prompt: "Review", runVisibility: "hidden" as const,
  model: { provider: "test", id: "test" }, thinkingLevel: "off" as const,
  trigger: { kind: "schedule" as const, cron: "0 9 * * *", timezone: "America/New_York" } };

function automations() {
  const dir = scratch(), file = join(dir, "product.sqlite");
  SessionStore.load(file).close();
  const store = new AutomationStore(file), lifecycle = new LifecycleGate();
  const execute = vi.fn<AutomationRunner["execute"]>(async () => {});
  const manager = new AutomationManager(store, { execute }, lifecycle);
  return { store, manager, execute, lifecycle, async close() {
    await manager.close(); vi.useRealTimers(); rmSync(dir, { recursive: true, force: true });
  } };
}

describe("wall-clock automation ownership", () => {
  it("keeps 09:00 across DST and skips a paused tick without catch-up", async () => {
    const f = automations();
    try {
      vi.useFakeTimers(); vi.setSystemTime(new Date("2026-03-07T13:59:59Z"));
      const job = f.manager.create(definition);
      expect(job.nextRunAt).toBe(Date.parse("2026-03-07T14:00:00Z"));
      f.manager.start(); f.lifecycle.setPaused(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.manager.get(job.id)?.nextRunAt).toBe(Date.parse("2026-03-08T13:00:00Z"));
      f.lifecycle.setPaused(false);
      await vi.advanceTimersByTimeAsync(23 * 3600_000 - 1);
      expect(f.manager.history(job.id)).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.execute).toHaveBeenCalledTimes(1);
      expect(f.manager.history(job.id)).toMatchObject([{ triggerKind: "schedule", status: "completed" }]);
    } finally { await f.close(); }
  });

  it("an old timer cannot run a replacement calendar on its old tick", async () => {
    const f = automations();
    try {
      vi.useFakeTimers(); vi.setSystemTime(new Date("2026-03-07T13:59:59Z"));
      f.manager.start();
      const job = f.manager.create(definition);
      f.store.update(job.id, { trigger: { ...definition.trigger, cron: "1 9 * * *" } }, job.revision);
      expect(f.manager.get(job.id)?.nextRunAt).toBe(Date.parse("2026-03-07T14:01:00Z"));
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.execute).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.execute).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
  });

  it("rearming timers keeps a live execution and its original settlement", async () => {
    const f = automations();
    let release!: () => void;
    f.execute.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
    try {
      f.manager.start();
      const job = f.manager.create({ ...definition, trigger: { kind: "manual" } });
      const run = f.manager.runNow(job.id, job.revision)!;
      f.manager.stop(); f.manager.start();
      expect(f.store.getRun(run.id)?.status).toBe("running");
      release();
      await expect.poll(() => f.store.getRun(run.id)?.status).toBe("completed");
      expect(f.execute).toHaveBeenCalledTimes(1);
    } finally { release?.(); await f.close(); }
  });

  it("reports a rejected claim without running or logging the prompt", async () => {
    const f = automations();
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      f.manager.start();
      const job = f.manager.create({ ...definition, trigger: { kind: "manual" } });
      f.manager.subscribe(() => { f.store.failInterruptedRuns(); });
      const run = f.manager.runNow(job.id, job.revision)!;
      await expect.poll(() => diagnostic.mock.calls.length).toBe(1);
      expect(diagnostic.mock.calls[0]?.[0]).toContain(run.id);
      expect(diagnostic.mock.calls[0]?.[0]).not.toContain(job.prompt);
      expect(f.execute).not.toHaveBeenCalled();
      expect(f.store.getRun(run.id)?.status).toBe("failed");
    } finally { diagnostic.mockRestore(); await f.close(); }
  });

  it("startup settles queued and claimed runs once; neither a stale claim nor late success reopens them", async () => {
    const f = automations();
    try {
      const job = f.manager.create(definition);
      const queued = f.store.createRun(job.id, "manual"), running = f.store.createRun(job.id, "schedule");
      f.store.updateRun(running.id, { status: "running", startedAt: Date.now() });
      f.manager.start();
      expect(f.store.updateRun(queued.id, { status: "running", startedAt: Date.now() })).toBeUndefined();
      expect(f.store.updateRun(running.id, { status: "completed", completedAt: Date.now() })).toBeUndefined();
      expect(f.store.failInterruptedRuns()).toBe(0);
      expect(f.manager.history(job.id).map(run => run.status)).toEqual(["failed", "failed"]);
      expect(f.execute).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
});
