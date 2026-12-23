// UNRUN. Real nativeScheduleProduct + SQLite + SessionStore/readiness + actual
// native scheduling/ToolTask/index composition. The HostCheck below is explicitly
// a SYNTHETIC ADMISSION PROBE, NOT QuickJS/product execution or source authority.
// Product execution is deliberately disabled pending the parent's retained/final guards.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createModels } from "@promi/runtime/models";
import { PromiRuntime, createSchedules, Schedules, isProductUntilReady, type Schedule } from "@promi/runtime";
import { context, NestedCallDoc, ToolTask, AgentDoc, type TaskId, type ToolTaskResult, type SetTimer } from "@promi/runtime/native";
import { openNodeSqliteStorage } from "@promi/runtime/node";
import type { HostCheck, HostCheckScope } from "../../runtime/src/schedules";
import { createScheduledToolBridge, occurrenceKey } from "../../runtime/src/until-bridge";
import { UntilCalls } from "../../runtime/src/until-call-index";
import { createUntilCodemode } from "../../runtime/src/until-codemode";
import { SessionStore } from "../src/core/chats/session-store.js";
import { nativeScheduleProduct } from "../src/core/scheduling/schedule-view.js";
import { forkProduct, ProductChat, rowIdentity, hash } from "../src/core/system/product-tools/state.js";
const bg = context.BACKGROUND_CONTEXT;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve };
}
class Clock {
  time = 1700000000000;
  timers = new Set<{ at: number; call: () => void }>();
  now = () => this.time;
  setTimer: SetTimer = (call, delay) => { const t = { at: this.time + delay, call }; this.timers.add(t); return () => { this.timers.delete(t); }; };
  advance(ms: number) { this.time += ms; for (const t of [...this.timers]) if (t.at <= this.time) { this.timers.delete(t); t.call(); } }
}
async function fixture(machine = false) {
  const dir = await mkdtemp(join(tmpdir(), "promi-until-binding-")), clock = new Clock();
  const store = SessionStore.load(join(dir, "product.sqlite"));
  const bridge = createScheduledToolBridge({ restricted: true });
  const entered = deferred(), release = deferred();
  const scopes: HostCheckScope[] = [];
  let body: (scope: HostCheckScope, signal: AbortSignal) => Promise<boolean> = async () => { entered.resolve(); await release.promise; return false; };
  let workers = 0, admitting = true;
  const until = machine ? createUntilCodemode({ mode: "product", version: "admission-only-v1", tools: [], onWorkerStarted() { workers++; },
    assertSource(code) { if (code !== "return true") throw new Error("Fixture source rejected"); },
    async assertArguments() { throw new Error("No nested tools permitted in this disabled fixture"); },
    async sanitizeMachine() { throw new Error("Disabled machine must not execute"); },
    async sanitizeToolResult() { throw new Error("Disabled tools must not execute"); },
  }) : undefined;
  const check: HostCheck = until?.check ?? { version: "admission-only-v1", replay: "safe", async run(_args, _ctx, signal, scope) {
    scopes.push(scope); return body(scope, signal);
  } };
  const product = nativeScheduleProduct({ row: id => store.get(id), assertAdmission() { if (!admitting) throw new Error("Fixture admission closed"); },
    // Synthetic NO-INFERENCE readiness policy. Actual product/readiness/row/source
    // resolution stays real; this does not prove production model availability.
    async assertModel(tx, selected) { if ((await tx.doc(AgentDoc, selected)).model) throw new Error("Inference forbidden in this fixture"); } });
  const schedules = createSchedules({ product, checks: { probe: check } });
  const runtime = await PromiRuntime.open(await openNodeSqliteStorage(join(dir, "native.sqlite")), {
    extensions: [schedules.extension, ...(until ? [until.extension] : [])], models: createModels(), policy: () => ({ kind: "deny", revision: "admission-only" }),
    now: clock.now, setTimer: clock.setTimer, settings: { compaction: { enabled: false }, retry: { maxRetries: 0 } },
  });
  runtime.bindLifecycle(schedules); bridge.bindSchedules(schedules); runtime.bindLifecycle(bridge);
  if (until) { until.bindSchedules(schedules, "probe"); runtime.bindLifecycle(until); }
  const row = { id: "chat", kind: "chat" as const, sessionFile: "", title: "chat", createdAt: clock.now(), updatedAt: clock.now() };
  store.upsert(row);
  const source = await runtime.create(row.id);
  await source.commit(async tx => Object.assign(await tx.doc(ProductChat, source.id), { publicId: row.id, rowIdentity: rowIdentity(row), phase: "ready" }), bg);
  const spec: Schedule = { kind: "until", requestId: "probe", title: "Admission probe", reminder: "No machine evidence", at: clock.now() + 1000,
    everyMs: 300000, maxChecks: 1, timeoutMs: 60000, check: "probe", version: check.version, args: machine ? "return true" : "not executable code" };
  const id = await schedules.schedule(source.id, spec);
  await expect.poll(async () => (await runtime.engine.getTask(id, bg))?.state.status).toBe("sleeping");
  let serial = 0;
  const replace = () => forkProduct(runtime, row.id, rowIdentity(row), { publicId: row.id, rowIdentity: rowIdentity(row), replace: true, creation: hash({ rewind: ++serial }) });
  // A is archived BEFORE check setup, so real rewind of selected B remains legal
  // while the background check/timer belongs to A. No readiness bypass/mapping mock.
  const selected = await replace();
  let closed = false;
  return { runtime, schedules, bridge, product, source, selected, id, spec, row, store, clock, scopes, entered, release, replace, until, workers: () => workers,
    setBody(next: typeof body) { body = next; },
    async start() {
      clock.advance(1000); runtime.resume();
      await Promise.race([entered.promise, runtime.engine.waitForTask(id, bg).then(() => { throw new Error("Admission probe ended before its gate"); })]);
    },
    async close() {
      if (closed) return; closed = true;
      // Release host-only probe waits before native cancellation/close join.
      release.resolve(); admitting = false;
      try { await schedules.cancel(source.id, spec.requestId); } finally { await runtime.close(); await until?.close(); store.close(); await rm(dir, { recursive: true, force: true }); }
    },
  };
}

describe("selected until admission binding (UNRUN; no final guard/execution claim)", () => {
  it("binds the actual until evaluator to the actual schedules but keeps product native execution disabled", async () => {
    const f = await fixture(true);
    try {
      expect(f.until?.productExecutionReady).toBe(false);
      expect(isProductUntilReady(f.until, f.schedules)).toBe(false);
      expect(isProductUntilReady({ ...f.until, productExecutionReady: true }, f.schedules)).toBe(false);
      expect(() => f.until!.bindSchedules(f.schedules, "not-registered")).toThrow("not registered");
      f.clock.advance(1000); f.runtime.resume();
      await f.runtime.engine.waitForTask(f.id, bg);
      expect((await f.schedules.list(f.source.id))[0]?.last?.result).toMatchObject({ status: "check_failed", checks: 1 });
      expect(f.workers()).toBe(0);
      expect((await f.runtime.engine.snapshot(UntilCalls, f.id, `until-${f.spec.at}-1`, bg))?.task).toBeUndefined();
      expect(await f.runtime.publicIdentity(f.source.id)).toBeUndefined();
    } finally { await f.close(); }
  });

  it("reads the real archived root/checkpoint/receipt and returns detached selected binding; rejects forged and missing binding", async () => {
    const f = await fixture();
    try {
      await f.start(); const scope = f.scopes[0]!;
      const value = await f.runtime.engine.commit(tx => f.schedules.readUntilCheckTx(tx, scope), bg);
      expect(value.productBound).toBe(true);
      expect(value.scope.binding).toEqual({ source: f.source.id, publicId: f.row.id, identity: rowIdentity(f.row) });
      expect(value.scope.targetConversationId).toBe(f.selected.id);
      expect(value.selectedConversationId).toBe(f.selected.id);
      const coordinatesOnly = { taskId: scope.taskId, conversationId: scope.conversationId, occurrence: scope.occurrence, check: scope.check };
      expect((await f.runtime.engine.commit(tx => f.schedules.readUntilCheckTx(tx, coordinatesOnly), bg)).scope.binding).toEqual(value.scope.binding);
      expect(await f.runtime.publicIdentity(f.source.id)).toBeUndefined();
      // This mutation is after the real transaction has expired; it must not revoke
      // a Chord draft or mutate the authoritative receipt.
      value.scope.binding!.identity = "detached-only";
      expect((await f.runtime.engine.commit(tx => f.schedules.readUntilCheckTx(tx, scope), bg)).scope.binding?.identity).toBe(rowIdentity(f.row));
      await expect(f.runtime.engine.commit(tx => f.schedules.readUntilCheckTx(tx, { ...scope, binding: { ...scope.binding!, identity: "forged" } }), bg)).rejects.toThrow("binding mismatch");
      await expect(f.runtime.engine.commit(tx => f.schedules.readUntilCheckTx(tx, { ...scope, targetConversationId: f.source.id }), bg)).rejects.toThrow("target mismatch");
      await f.runtime.engine.commit(async tx => { delete (await tx.doc(Schedules, f.source.id)).items.find(i => i.task === f.id)!.binding; }, bg);
      await expect(f.runtime.engine.commit(tx => f.schedules.readUntilCheckTx(tx, scope), bg)).rejects.toThrow("binding is incomplete");
    } finally { await f.close(); }
  });

  it("retries actual prepare before first root admission, joins old native timer, and charges no check/error", async () => {
    const f = await fixture(), second = deferred();
    let secondScope: HostCheckScope | undefined;
    try {
      f.setBody(async (scope, signal) => {
        if (f.scopes.length === 1) {
          f.entered.resolve(); await f.release.promise;
          await f.bridge.admit(scope, "codemode_check", { code: "return true" }, bg);
          throw new Error("stale admission unexpectedly succeeded");
        }
        secondScope = scope; second.resolve();
        // Keep the real scheduler check phase live until actual parent cancellation.
        await new Promise<void>((resolve) => {
          const stop = () => { signal.removeEventListener("abort", stop); resolve(); };
          signal.addEventListener("abort", stop, { once: true });
          if (signal.aborted) stop();
        });
        return false;
      });
      await f.start();
      const before = await f.runtime.engine.getTask(f.id, bg);
      const checkpoint = before?.state.checkpoint;
      if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint) || typeof checkpoint.timer !== "number") throw new Error("No native check timer");
      const oldTimer = checkpoint.timer as TaskId;
      const replacement = await f.replace(); f.release.resolve(); await second.promise;
      expect(secondScope?.check).toBe(1);
      expect(secondScope?.occurrence).toBe(f.spec.at);
      expect(secondScope?.targetConversationId).toBe(replacement.id);
      const task = await f.runtime.engine.getTask(f.id, bg);
      expect(task?.state.checkpoint).toMatchObject({ phase: "check", checks: 0, errors: 0, at: f.spec.at, target: replacement.id });
      expect((await f.runtime.engine.getTask(oldTimer, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
      const calls = await f.runtime.engine.snapshot(UntilCalls, f.id, occurrenceKey(secondScope!), bg);
      expect(calls?.task).toBeUndefined(); expect(calls?.accepted).toBeUndefined();
      expect((await f.runtime.engine.snapshot(NestedCallDoc, f.id, occurrenceKey(secondScope!), bg))?.taskId).toBeUndefined();
    } finally { await f.close(); }
  });

  it("pins accepted Calls to actual target; later replacement cannot migrate replay or mint a preadmission retry", async () => {
    const f = await fixture(), admitted = deferred();
    let root: TaskId | undefined;
    try {
      f.setBody(async scope => {
        root = await f.bridge.admit(scope, "codemode_check", { code: "return true" }, bg);
        f.entered.resolve(); admitted.resolve(); await f.release.promise; return false;
      });
      await f.start(); await admitted.promise;
      const scope = f.scopes[0]!, key = occurrenceKey(scope);
      const call = await f.bridge.resolveIndexedCall(root!, bg);
      expect(call.rootTaskId).toBe(root);
      expect(call.executionConversationId).toBe(f.selected.id);
      await f.runtime.engine.commit(tx => call.assertExecutionScope(tx), bg);
      expect(await f.bridge.isIndexedRootCall(root!, bg)).toBe(true);
      const receipt = await f.runtime.engine.snapshot(UntilCalls, f.id, key, bg);
      const rollback = new Error("fixture rollback");
      await expect(f.runtime.engine.commit(async tx => {
        delete (await tx.doc(UntilCalls, f.id, key, null)).accepted;
        await expect(f.bridge.resolveIndexedCallTx(tx, root!)).rejects.toThrow("receipt is unbound");
        throw rollback;
      }, bg)).rejects.toBe(rollback);
      expect(receipt?.accepted?.scope.binding).toEqual(scope.binding);
      expect(receipt?.accepted?.selectedConversationId).toBe(f.selected.id);
      await f.replace();
      await expect(f.bridge.admit(scope, "codemode_check", { code: "return true" }, bg)).rejects.toThrow("Accepted until target changed");
      await expect(f.runtime.engine.commit(tx => call.assertExecutionScope(tx), bg)).rejects.toThrow("Accepted until target changed");
      expect(await f.bridge.isIndexedRootCall(root!, bg)).toBe(false);
      expect((await f.runtime.engine.snapshot(UntilCalls, f.id, key, bg))?.accepted).toEqual(receipt?.accepted);
    } finally { await f.close(); }
  });

  it("denies unbound product bridge and a real ToolTask sibling with forged call-parent strings", async () => {
    const f = await fixture();
    try {
      await f.start(); const scope = f.scopes[0]!;
      const unbound = createScheduledToolBridge({ restricted: true }); f.runtime.bindLifecycle(unbound);
      await expect(unbound.admit(scope, "codemode_check", { code: "return true" }, bg)).rejects.toThrow("not bound");
      const root = await f.bridge.admit(scope, "codemode_check", { code: "return true" }, bg);
      expect((await f.bridge.resolveIndexedCall(root, bg)).rootTaskId).toBe(root);
      let sibling: TaskId<ToolTaskResult> | undefined;
      const created = f.runtime.engine.commit(async tx => {
        const fakeParentCall = `scheduled-return:${f.id}/${occurrenceKey(scope)}`;
        sibling = await tx.createTask(ToolTask, { kind: "nested", parent: f.id, parentCallId: fakeParentCall, key: "spoof", restricted: 1, progress: false,
          call: { type: "toolCall", id: `${fakeParentCall}/spoof`, name: "codemode_check", arguments: { code: "return true" } } },
        { conversationId: f.source.id, ownership: { kind: "task", taskId: f.id } });
        (await tx.doc(NestedCallDoc, f.id, "spoof", null)).taskId = sibling;
      }, bg);
      // Queue the read BEFORE scheduling can reserve the new sibling: a separate
      // genuine native transaction avoids forbidden read-after-table-write and
      // proves wrong ancestry while the real ToolTask is still live.
      const checked = f.runtime.engine.commit(async tx => {
        if (sibling === undefined) throw new Error("Missing native sibling fixture");
        await expect(f.bridge.resolveIndexedCallTx(tx, sibling)).rejects.toThrow("nested parent unavailable");
      }, bg);
      await Promise.all([created, checked]);
    } finally { await f.close(); }
  });
});
