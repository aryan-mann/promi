// UNRUN. Native composition regressions, not full product/consent integration.
// Real QuickJS, ToolTasks, SQLite, selected Models, durableSecurity/ToolPolicyStore,
// source-owned Vault slots and parent writer. Only private HTTP is synthetic.
import { NestedCallDoc, UntilCalls, occurrenceKey, type JsonValue } from "@promi/runtime/native";
import { describe, expect, it } from "vitest";
import { fixture, gate, bg } from "./native-until-task-authority.fixture.js";
const zero = { checks: 0, pendingChecks: 0, tasks: 0, pendingTasks: 0, operations: 0, observers: 0 };
const caught = "let caught = false; try { await tools.audited_read({}); } catch (_) { caught = true; } if (!caught) throw new Error('expected rejection'); return false;";
const selected = "const value = await tools.audited_read({}); if (value !== false) throw new Error('expected structured error value'); return false;";
const uncaught = "await tools.audited_read({}); return false;";
const reached = async (g: ReturnType<typeof gate>) => { await expect.poll(() => g.done, { timeout: 15000 }).toBe(true); };
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function refused(f: Fixture) {
  await expect.poll(async () => {
    const task = await f.runtime.engine.getTask(f.task, bg), cp = task?.state.checkpoint;
    return task?.state.status === "terminal" || !!(cp && typeof cp === "object" && !Array.isArray(cp) && cp.checks === 1);
  }, { timeout: 15000 }).toBe(true);
  expect((await f.checkpoint()) ?? {}).not.toMatchObject({ checks: 1, errors: 0 });
  await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
  expect(f.workers).toHaveLength(1); expect(f.workers[0]!.exited).toBe(true);
}
async function rootResult(f: Fixture) {
  const scope = f.scope();
  const index = await f.runtime.engine.snapshot(UntilCalls, scope.taskId, occurrenceKey(scope), bg);
  if (!index?.task) throw new Error("Missing actual indexed native root");
  const doc = await f.runtime.engine.snapshot(NestedCallDoc, scope.taskId, occurrenceKey(scope), bg);
  if (doc?.taskId !== index.task || !doc.result) throw new Error("Missing actual indexed result");
  return { scope, id: index.task, doc };
}

describe("until handled ordinary errors versus native/authority failure (UNRUN)", () => {
  it.each(["structured-error", "rejected-error"] as const)("accepts %s handled by actual QuickJS through the awaited original parent writer", async readResult => {
    const script = readResult === "structured-error" ? selected : caught;
    const f = await fixture(false, undefined, {}, false, true, { code: script, readResult });
    const paused = gate(), forward = gate(); let writer = false;
    f.control.afterRun = async () => { paused.resolve(); await forward.promise; };
    f.control.finalTx = async tx => {
      const child = await tx.task(f.api().taskId);
      expect(child?.state).toMatchObject({ status: "terminal", outcome: { status: "completed" } });
      const s = f.scope(), index = await tx.doc(UntilCalls, s.taskId, occurrenceKey(s), null);
      if (!index.task) throw new Error("Missing actual root");
      expect((await tx.task(index.task))?.state).toMatchObject({ status: "terminal", outcome: { status: "completed" } });
      expect((await tx.doc(NestedCallDoc, s.taskId, occurrenceKey(s), null)).result).toMatchObject({ taskId: index.task, isError: false, structuredOutput: false });
      (await tx.doc(f.Probe)).n = 2; writer = true;
    };
    let childResult: JsonValue | undefined;
    const observation = f.runtime.engine.observeCommits({ advance: publication => {
      for (const change of publication.changes) {
        if (change.type !== "document" || change.kind !== "change" || change.record.kind !== NestedCallDoc.definition.kind) continue;
        const result = change.value.result;
        if (result && typeof result === "object" && !Array.isArray(result) && result.taskId === f.api().taskId) childResult = result;
      }
    }, end() {} });
    try {
      f.start(); await f.waitHook(); f.release.resolve(); await reached(paused);
      expect(childResult).toMatchObject({ taskId: f.api().taskId, isError: true });
      if (readResult === "structured-error") expect(childResult).toMatchObject({ structuredOutput: false });
      else expect(childResult && typeof childResult === "object" && !Array.isArray(childResult) ? childResult.structuredOutput : undefined).toBeUndefined();
      expect((await rootResult(f)).doc.result).toMatchObject({ isError: false, structuredOutput: false });
      expect(f.privateSource().operation().signal.aborted).toBe(true); expect(f.workers[0]!.exited).toBe(true);
      expect(() => f.privateAuthority.assertTask(f.api().taskId, f.api().models)).toThrow();
      expect(await f.checkpoint()).toMatchObject({ phase: "check", checks: 0 }); expect(writer).toBe(false);
      forward.resolve(); expect(await f.waitCheck()).toMatchObject({ checks: 1, errors: 0, phase: "prepare" });
      expect(writer).toBe(true); expect((await f.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(2);
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 }); expect(f.leaseCount()).toBe(1);
      await expect(f.privateAuthority.acquire(f.api().taskId, "model:until-publication-fixture", scope => f.privateSource().slots.open("model:until-publication-fixture", scope))).rejects.toThrow();
      expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 });
      // Original disposed handles remain denied; the bound factory can admit a new preparation.
      expect(f.until.productExecutionReady).toBe(true);
    } finally { observation.detach(); forward.resolve(); await f.close(); }
  }, 120000);

  it("refuses an uncaught nested rejection even though the root ToolTask itself completes with a machine-error result", async () => {
    const f = await fixture(false, undefined, {}, false, true, { code: uncaught, readResult: "rejected-error" });
    try {
      f.start(); await f.waitHook(); f.release.resolve(); expect(await f.waitCheck()).toMatchObject({ checks: 1, errors: 1 });
      const root = await rootResult(f);
      expect(root.doc.result).toMatchObject({ isError: true });
      expect((await f.runtime.engine.getTask(root.id, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "completed" } });
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero); expect(f.workers[0]!.exited).toBe(true);
      expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 });
    } finally { await f.close(); }
  }, 120000);

  it.each(["failed", "aborted"] as const)("does not repair an actual native %s child with script try/catch", async kind => {
    const f = await fixture(false, undefined, {}, false, true, { code: caught, readResult: kind === "failed" ? "throw" : "rejected-error" });
    try {
      f.start(); await f.waitHook(); const child = f.api().taskId;
      if (kind === "aborted") {
        const abort = f.runtime.engine.abortTask(child, bg); void abort.catch(() => {});
        await expect.poll(async () => (await f.runtime.engine.getTask(child, bg))?.abortRequested).toBe(true);
        f.release.resolve(); await abort;
      } else f.release.resolve();
      await refused(f);
      expect((await f.runtime.engine.getTask(child, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: kind } });
      expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 }); expect(f.leaseCount()).toBe(1);
    } finally { await f.close(); }
  }, 120000);

  it("does not turn denied original private acquisition into a handled data error or acquire a replacement after unlock", async () => {
    const f = await fixture(false, undefined, {}, false, true, { code: caught, readResult: "rejected-error" });
    try {
      await f.privateSource().vault.lock(); f.release.resolve(); f.start(); await refused(f);
      expect(f.privateSource().counts()).toEqual({ sends: 0, factories: 1 });
      await f.privateSource().lockUnlock(); // restoration is not authority to retry a consumed task/check
      await expect(f.openOriginal(f.scope(), bg, new AbortController().signal)).rejects.toThrow();
      await expect(f.handle().run(caught)).rejects.toThrow();
      expect(f.privateSource().counts()).toEqual({ sends: 0, factories: 1 }); expect(f.leaseCount()).toBe(1);
    } finally { await f.close(); }
  }, 120000);

  it("still rejects private source revocation after the handled-error root and VM have genuinely succeeded", async () => {
    const f = await fixture(false, undefined, {}, false, true, { code: caught, readResult: "rejected-error" });
    const paused = gate(), forward = gate();
    f.control.afterRun = async () => { paused.resolve(); await forward.promise; };
    try {
      f.start(); await f.waitHook(); f.release.resolve(); await reached(paused);
      expect((await rootResult(f)).doc.result).toMatchObject({ isError: false, structuredOutput: false });
      expect(f.privateSource().operation().signal.aborted).toBe(true); expect(f.workers[0]!.exited).toBe(true);
      await f.privateSource().lockUnlock(); forward.resolve(); await refused(f);
      await expect(f.openOriginal(f.scope(), bg, new AbortController().signal)).rejects.toThrow();
      expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 });
    } finally { forward.resolve(); await f.close(); }
  }, 120000);

  it.each(["result", "edge"] as const)("refuses original indexed %s ABA after successful handling, including exact canonical equality", async kind => {
    const f = await fixture(false, undefined, {}, false, true, { code: caught, readResult: "rejected-error" });
    const paused = gate(), forward = gate();
    f.control.afterRun = async () => { paused.resolve(); await forward.promise; };
    try {
      f.start(); await f.waitHook();
      const child = await f.runtime.engine.getTask(f.api().taskId, bg), input = child?.input;
      if (!child?.owner || !input || typeof input !== "object" || Array.isArray(input) || typeof input.key !== "string") throw new Error("Missing genuine nested task");
      const slot = await f.runtime.engine.snapshot(NestedCallDoc, child.owner, input.key, bg);
      if (!slot?.taskId || slot.taskId !== f.api().taskId) throw new Error("Missing genuine typed child index");
      const originalChild = slot.taskId;
      f.release.resolve(); await reached(paused);
      const root = await rootResult(f), s = root.scope, key = occurrenceKey(s);
      expect(root.doc.result).toMatchObject({ isError: false, structuredOutput: false });
      await f.runtime.engine.commit(async tx => {
        const doc = await tx.doc(NestedCallDoc, s.taskId, key, null);
        if (kind === "edge") doc.taskId = originalChild;
        else { if (!doc.result) throw new Error("Missing result"); doc.result.structuredOutput = true; } // still nonerror: canonical equality must reject
      }, bg);
      await f.runtime.engine.commit(async tx => { Object.assign(await tx.doc(NestedCallDoc, s.taskId, key, null), root.doc); }, bg);
      forward.resolve(); await refused(f);
      expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 }); expect(f.leaseCount()).toBe(1);
    } finally { forward.resolve(); await f.close(); }
  }, 120000);
});
