// UNRUN. Composition regression, NOT full product/consent/delivery integration.
// Genuine schedule/check/selected Agent/ToolTask/QuickJS/SQLite/Vault/plugin source,
// NativePrivateAuthority and durableSecurity + real ToolPolicyStore are in path.
// ONLY external HTTP is synthetic. No inference, accounts or inherited credentials.
import { createModels } from "@promi/runtime/models";
import { isProductUntilReady } from "@promi/runtime";
import { NestedCallDoc, UntilCalls, occurrenceKey } from "@promi/runtime/native";
import { describe, expect, it } from "vitest";
import { fixture, gate, bg, code } from "./native-until-task-authority.fixture.js";
const zero = { checks: 0, pendingChecks: 0, tasks: 0, pendingTasks: 0, operations: 0, observers: 0 };
const privateFixture = (limits = {}) => fixture(false, undefined, limits, false, true);
const reached = async (g: ReturnType<typeof gate>) => { await expect.poll(() => g.done, { timeout: 15000 }).toBe(true); };
async function settledWithoutSuccess(f: Awaited<ReturnType<typeof fixture>>) {
  await expect.poll(async () => {
    const record = await f.runtime.engine.getTask(f.task, bg), cp = record?.state.checkpoint;
    return record?.state.status === "terminal" || !!(cp && typeof cp === "object" && !Array.isArray(cp) && cp.checks === 1);
  }, { timeout: 15000 }).toBe(true);
  expect((await f.checkpoint()) ?? {}).not.toMatchObject({ checks: 1, errors: 0 });
  const items = await f.schedules.list(f.source.id);
  expect(items.find(item => item.task === f.task)?.last?.result?.status).not.toBe("matched");
  await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
}

describe("original until private source transfer (UNRUN)", () => {
  it("awaits actual private child + VM exit, then the SAME parent's writer accepts unchanged source without reopening I/O", async () => {
    const f = await privateFixture(), paused = gate(), forward = gate();
    f.control.afterRun = async () => { paused.resolve(); await forward.promise; };
    try {
      f.start(); await f.waitHook(); const api = f.api();
      const child = await f.runtime.engine.getTask(api.taskId, bg), input = child?.input;
      if (!child?.owner || !input || typeof input !== "object" || Array.isArray(input) || typeof input.key !== "string") throw new Error("Missing original native edge");
      const parent = child.owner, edgeKey = input.key;
      f.release.resolve(); await reached(paused);
      await expect(f.runtime.engine.commit(tx => tx.doc(NestedCallDoc, parent, edgeKey, null), bg)).rejects.toThrow(); // parent ToolTask is terminal: NEVER reopen its retired docs
      expect(f.workers).toHaveLength(1); expect(f.workers[0]!.exited).toBe(true);
      const source = f.privateSource();
      expect(source.operation().signal.aborted).toBe(true);
      expect(() => f.privateAuthority.assertTask(api.taskId, api.models)).toThrow();
      expect(() => f.privateAuthority.openPublicationSources(api.taskId, api.models)).toThrow();
      expect(source.counts()).toEqual({ sends: 1, factories: 1 });
      // The collector is sealed, but no parent result has been accepted yet.
      expect(await f.checkpoint()).toMatchObject({ phase: "check", checks: 0, errors: 0 });
      expect((await f.runtime.engine.getTask(api.taskId, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "completed" } });
      forward.resolve(); expect(await f.waitCheck()).toMatchObject({ phase: "prepare", checks: 1, errors: 0 });
      // waitCheck observes committed durable parent state, not just run() resolving.
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      expect(f.stats()).toMatchObject({ markers: 1, inferenceChecks: 0, executes: 1 });
      expect(f.leaseCount()).toBe(1); expect(source.counts()).toEqual({ sends: 1, factories: 1 });
      await expect(f.openOriginal(f.scope(), bg, new AbortController().signal)).rejects.toThrow();
      await expect(f.handle().run(code)).rejects.toThrow();
      // Readiness is not a retained/disposed task grant.
      expect(f.until.productExecutionReady).toBe(true); expect(isProductUntilReady(f.until, f.schedules)).toBe(true);
    } finally { forward.resolve(); await f.close(); }
  }, 120000);

  it.each(["lock-unlock", "consumer", "uuid", "external-vault", "selection", "definition", "plugin-config", "registry", "setup", "code"] as const)(
    "refuses original %s revocation/ABA AFTER child I/O disposal and BEFORE parent publication", async kind => {
      const f = await privateFixture(), paused = gate(), forward = gate();
      f.control.afterRun = async () => { paused.resolve(); await forward.promise; };
      try {
        f.start(); await f.waitHook(); f.release.resolve(); await reached(paused);
        const source = f.privateSource(); expect(source.operation().signal.aborted).toBe(true);
        expect(f.workers[0]!.exited).toBe(true);
        if (kind === "lock-unlock") await source.lockUnlock();
        if (kind === "consumer") { await source.vault.revokeUses(source.entry.id, (await source.vault.status()).revision); await source.approve(); }
        if (kind === "uuid") {
          await source.vault.remove(source.entry.id, { expectedRevision: (await source.vault.status()).revision });
          await source.vault.create({ key: "until.publication", value: "synthetic-new-entry-not-the-original", expectedRevision: (await source.vault.status()).revision });
        }
        if (kind === "external-vault") await source.externalVaultMutation();
        if (kind === "selection") source.selectionABA();
        if (kind === "definition") source.definitionABA();
        if (kind === "plugin-config") source.pluginConfigABA();
        if (kind === "registry") source.registryABA();
        if (kind === "setup") source.setupABA();
        if (kind === "code") await source.codeChange();
        forward.resolve(); await settledWithoutSuccess(f);
        expect(source.counts()).toEqual({ sends: 1, factories: 1 }); expect(f.leaseCount()).toBe(1);
        await expect(f.openOriginal(f.scope(), bg, new AbortController().signal)).rejects.toThrow();
      } finally { forward.resolve(); await f.close(); }
    }, 120000);

  it.each(["selection", "definition", "plugin-config", "registry", "setup"] as const)(
    "rejects %s at actual parent serialization, after supplied-Tx source refresh", async kind => {
      const f = await privateFixture(); let serialized = false, supplied = false;
      f.control.finalTx = async tx => {
        supplied = true; (await tx.doc(f.Probe)).n = 2;
        f.arm(() => { serialized = true;
          const source = f.privateSource();
          if (kind === "selection") source.selectionABA();
          if (kind === "definition") source.definitionABA();
          if (kind === "plugin-config") source.pluginConfigABA();
          if (kind === "registry") source.registryABA();
          if (kind === "setup") source.setupABA();
        });
      };
      try {
        f.start(); await f.waitHook(); f.release.resolve(); await settledWithoutSuccess(f);
        expect(supplied).toBe(true); expect(serialized).toBe(true);
        expect((await f.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(1);
        expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 }); expect(f.workers[0]!.exited).toBe(true);
      } finally { await f.close(); }
    }, 120000);

  it("rejects wrong original source/Models/task and live original nested-edge ABA, without reissuing the original lease", async () => {
    const f = await privateFixture();
    try {
      f.start(); await f.waitHook(); const api = f.api(), source = f.privateSource();
      expect(() => source.manager.captureSource({ ...source.source })).toThrow();
      await expect(f.authority.proveTask({ ...api, models: createModels() }, bg)).rejects.toThrow();
      await expect(f.authority.proveTask({ ...api, taskId: f.task }, bg)).rejects.toThrow();
      await expect(f.authority.open({ ...f.scope(), targetConversationId: f.source.id }, bg, new AbortController().signal)).rejects.toThrow();
      const record = await f.runtime.engine.getTask(api.taskId, bg), input = record?.input;
      if (!record?.owner || !input || typeof input !== "object" || Array.isArray(input) || typeof input.key !== "string") throw new Error("Missing genuine nested edge");
      const parent = record.owner, key = input.key;
      const indexed = await f.runtime.engine.snapshot(UntilCalls, f.scope().taskId, occurrenceKey(f.scope()), bg);
      if (!indexed?.task) throw new Error("Missing genuine root index");
      const original = await f.runtime.engine.snapshot(NestedCallDoc, parent, key, bg);
      if (!original?.taskId || original.taskId !== api.taskId) throw new Error("Missing genuine original nested index");
      const originalTask = original.taskId;
      await f.runtime.engine.commit(async tx => { (await tx.doc(NestedCallDoc, parent, key, null)).taskId = indexed.task; }, bg);
      await f.runtime.engine.commit(async tx => { (await tx.doc(NestedCallDoc, parent, key, null)).taskId = originalTask; }, bg);
      f.release.resolve(); await settledWithoutSuccess(f); expect(f.leaseCount()).toBe(1);
    } finally { await f.close(); }
  }, 120000);

  it.each(["root-index", "root-edge-retire", "selected-target"] as const)("keeps original %s ownership through child disposal", async kind => {
    const f = await privateFixture(), paused = gate(), forward = gate();
    f.control.afterRun = async () => { paused.resolve(); await forward.promise; };
    try {
      f.start(); await f.waitHook(); f.release.resolve(); await reached(paused);
      expect(f.privateSource().operation().signal.aborted).toBe(true);
      if (kind === "selected-target") await f.replace();
      else if (kind === "root-edge-retire") {
        const s = f.scope();
        await f.runtime.engine.commit(tx => tx.retireDoc(NestedCallDoc, s.taskId, occurrenceKey(s)), bg);
      } else {
        const s = f.scope(), key = occurrenceKey(s);
        const original = await f.runtime.engine.snapshot(UntilCalls, s.taskId, key, bg);
        if (!original?.fingerprint) throw new Error("Missing original check index");
        await f.runtime.engine.commit(async tx => { (await tx.doc(UntilCalls, s.taskId, key, null)).fingerprint = "wrong-original"; }, bg);
        await f.runtime.engine.commit(async tx => { Object.assign(await tx.doc(UntilCalls, s.taskId, key, null), original); }, bg);
      }
      forward.resolve(); await settledWithoutSuccess(f);
      expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 }); expect(f.leaseCount()).toBe(1);
    } finally { forward.resolve(); await f.close(); }
  }, 120000);

  it("source invalidation during the actual nested hook does not report collection until VM and owned calls join", async () => {
    const f = await privateFixture();
    try {
      f.start(); await f.waitHook(); expect(f.workers[0]!.exited).toBe(false);
      f.privateSource().selectionABA();
      expect(f.authority.retainedCounts().checks).toBe(1);
      expect(await f.checkpoint()).toMatchObject({ checks: 0 }); // nested afterTool is genuinely held
      f.release.resolve(); await settledWithoutSuccess(f);
      expect(f.workers[0]!.exited).toBe(true); expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 });
    } finally { await f.close(); }
  }, 120000);

  it("keeps failed native preparation tombstones, with no source proof reopened on restored registry", async () => {
    const f = await privateFixture(), failed = gate(), forward = gate();
    f.control.failedOpen = async () => { failed.resolve(); await forward.promise; };
    try {
      f.runtime.uninstall(f.adapter); f.start(); await reached(failed);
      f.runtime.install(f.adapter);
      await expect(f.openOriginal(f.scope(), bg, new AbortController().signal)).rejects.toThrow();
      expect(f.privateSource().counts()).toEqual({ sends: 0, factories: 0 }); expect(f.leaseCount()).toBe(0);
      forward.resolve(); expect(await f.waitCheck()).toMatchObject({ checks: 1, errors: 1 });
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
    } finally { forward.resolve(); await f.close(); }
  }, 120000);

  it("retries ONLY a fresh genuine timer after preadmission selection moves, then performs one private read", async () => {
    const f = await privateFixture(), paused = gate(), forward = gate(); let first = true;
    f.control.beforeRun = async () => { if (first) { first = false; paused.resolve(); await forward.promise; } };
    try {
      f.start(); await reached(paused); const original = f.preparations[0]!;
      await f.replace(); forward.resolve(); await f.waitHook();
      expect(f.preparations).toHaveLength(2); expect(f.preparations[1]!.timer).not.toBe(original.timer);
      expect(f.preparations[1]).toMatchObject({ checks: 0, errors: 0, deadline: original.deadline });
      f.release.resolve(); expect(await f.waitCheck()).toMatchObject({ checks: 1, errors: 0 });
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 }); expect(f.leaseCount()).toBe(2);
    } finally { forward.resolve(); await f.close(); }
  }, 120000);

  it("backpressures overlapping checks while original private captures remain active and collects after final writer", async () => {
    const f = await privateFixture({ maxActiveChecks: 1, maxActiveTasks: 2 });
    try {
      f.start(); await f.waitHook(); const overlapping = await f.scheduleNext("private-overlap"); f.tick();
      expect(await f.waitCheck(overlapping)).toMatchObject({ checks: 1, errors: 1 });
      expect(f.privateSource().counts()).toEqual({ sends: 1, factories: 1 }); expect(f.leaseCount()).toBe(1);
      await f.cancel(overlapping); f.release.resolve(); expect(await f.waitCheck()).toMatchObject({ checks: 1, errors: 0 });
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
    } finally { await f.close(); }
  }, 120000);
});
