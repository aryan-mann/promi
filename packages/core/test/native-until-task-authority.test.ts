// UNRUN. Private native/SQLite composition, not service/product readiness.
// Baseline v9 workflows preserved; fixture is factored out for real lifecycle stress.
import { createModels } from "@promi/runtime/models";
import { isProductUntilReady } from "@promi/runtime";
import { defineExtension, UntilCalls, NestedCallDoc, occurrenceKey } from "@promi/runtime/native";
import { describe, expect, it } from "vitest";
import { NativeUntilTaskAuthority } from "../src/core/scheduling/until-task-authority.js";
import { fixture, bg } from "./native-until-task-authority.fixture.js";
const zero = { checks: 0, pendingChecks: 0, tasks: 0, pendingTasks: 0, operations: 0, observers: 0 };

describe("private native until task authority (UNRUN)", () => {
  it("uses one original lease and actual selected cwd/catalogue/hooks/Models; normal private-owner disposal does not revoke parent", async () => {
    const f = await fixture(); try {
      f.start(); await f.waitHook();
      expect(f.lease).toHaveBeenCalledTimes(1);
      expect(f.handle().accepted.selectedConversationId).toBe(f.selected.id);
      expect(await f.authority.open(f.scope(), bg, new AbortController().signal)).toBe(f.handle());
      const proof = await f.authority.proveTask(f.api(), bg); proof.guard.assertCurrent();
      expect(await f.runtime.publicIdentity(f.source.id)).toBeUndefined();
      expect(f.stats()).toEqual({ markers: 0, inferenceChecks: 0, executes: 1, hooks: 1 });
      expect(await f.settled()).toMatchObject({ checks: 1, errors: 0 });
      expect(() => f.privateAuthority.assertTask(f.api().taskId, f.api().models)).toThrow();
      expect((await f.runtime.engine.getTask(f.task, bg))?.abortRequested).toBe(false);
      expect(f.lease).toHaveBeenCalledTimes(1);
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
      // Readiness is not a retained/disposed task grant.
      expect(f.until.productExecutionReady).toBe(true); expect(isProductUntilReady(f.until, f.schedules)).toBe(true);
    } finally { await f.close(); }
  }, 120000);
  it("rejects wrong Models, task IDs and selected target assertions without another lease", async () => {
    const f = await fixture(); try {
      f.start(); await f.waitHook();
      await expect(f.authority.proveTask({ ...f.api(), models: createModels() }, bg)).rejects.toThrow();
      await expect(f.authority.proveTask({ ...f.api(), taskId: f.task }, bg)).rejects.toThrow();
      await expect(f.authority.open({ ...f.scope(), targetConversationId: f.source.id }, bg, new AbortController().signal)).rejects.toThrow();
      expect(f.lease).toHaveBeenCalledTimes(1); expect(await f.settled()).toMatchObject({ errors: 0 });
    } finally { await f.close(); }
  }, 120000);
  it.each(["registry", "source", "policy", "trust", "selected-target", "index", "nested-index"] as const)("rejects %s ABA after a genuine selected awaited hook", async what => {
    const f = await fixture(); try {
      f.start(); await f.waitHook();
      if (what === "registry") { f.runtime.install(defineExtension({ name: f.adapter.name })); f.runtime.install(f.adapter); }
      else if (what === "source") {
        f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.selectedCwd, f.row.id);
        f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.paths.workspaceDir, f.row.id);
      } else if (what === "policy") {
        const row = f.sql.prepare("SELECT document FROM security_policy_settings WHERE id=1").get();
        if (typeof row?.document !== "string") throw new Error("Missing policy owner");
        f.sql.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run('{"aba":true}');
        f.sql.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(row.document);
      } else if (what === "trust") { f.trust.add(f.selectedCwd, "read"); f.trust.remove(f.selectedCwd); }
      else if (what === "selected-target") { await f.replace(); }
      else if (what === "index") {
        const s = f.scope(), key = occurrenceKey(s);
        const original = (await f.runtime.engine.snapshot(UntilCalls, s.taskId, key, bg))!;
        await f.runtime.engine.commit(async tx => { (await tx.doc(UntilCalls, s.taskId, key, null)).fingerprint = "forged"; }, bg);
        await f.runtime.engine.commit(async tx => { Object.assign(await tx.doc(UntilCalls, s.taskId, key, null), original); }, bg);
      } else {
        const record = await f.runtime.engine.getTask(f.api().taskId, bg), input = record?.input;
        if (!record?.owner || !input || typeof input !== "object" || Array.isArray(input) || typeof input.key !== "string") throw new Error("Missing native nested edge");
        const owner = record.owner, key = input.key;
        const edge = await f.runtime.engine.snapshot(NestedCallDoc, owner, key, bg);
        const root = await f.runtime.engine.snapshot(UntilCalls, f.scope().taskId, occurrenceKey(f.scope()), bg);
        if (!edge?.taskId || !root?.task) throw new Error("Missing genuine typed native tool identities");
        expect(edge.taskId).toBe(record.id); expect(root.task).not.toBe(edge.taskId);
        await f.runtime.engine.commit(async tx => { (await tx.doc(NestedCallDoc, owner, key, null)).taskId = root.task; }, bg);
        await f.runtime.engine.commit(async tx => { (await tx.doc(NestedCallDoc, owner, key, null)).taskId = edge.taskId; }, bg);
      }
      await expect(f.authority.proveTask(f.api(), bg)).rejects.toThrow();
      expect(await f.settled()).toMatchObject({ checks: 1, errors: 1 }); expect(f.lease).toHaveBeenCalledTimes(1);
      await expect(f.authority.open(f.scope(), bg, new AbortController().signal)).rejects.toThrow();
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
    } finally { await f.close(); }
  }, 120000);
  it("refuses an actual selected Agent without the installed mandatory permission extension", async () => {
    const f = await fixture(false, undefined, {}, true); try {
      f.start(); expect(await f.settled()).toMatchObject({ checks: 1, errors: 1 });
      expect(f.stats()).toEqual({ markers: 0, inferenceChecks: 0, executes: 0, hooks: 0 });
      expect(f.leaseCount()).toBe(1);
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
    } finally { await f.close(); }
  }, 120000);
  it.each(["ask", "judge"] as const)("denies actual %s policy without judge/context/dialog/inference or execute", async kind => {
    const f = await fixture(false, kind); try {
      f.start(); expect(await f.settled()).toMatchObject({ checks: 1, errors: 1 });
      expect(f.stats()).toEqual({ markers: 0, inferenceChecks: 0, executes: 0, hooks: 0 }); expect(f.lease).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
  }, 120000);
  it("a second concrete issuer cannot reissue an existing indexed check", async () => {
    const f = await fixture(); let replacement: NativeUntilTaskAuthority | undefined;
    try {
      f.start(); await f.waitHook();
      replacement = new NativeUntilTaskAuthority({ runtime: f.runtime, schedules: f.schedules, privateAuthority: f.privateAuthority,
        tools: ["audited_read"], registrations: [{ extension: f.until.extension, tool: f.until.extension.tools![0]! }, { extension: f.adapter, tool: f.adapter.tools![0]! }] });
      await expect(replacement.open(f.scope(), bg, new AbortController().signal)).rejects.toThrow();
      expect(f.lease).toHaveBeenCalledTimes(1); expect(await f.settled()).toMatchObject({ errors: 0 });
      await expect.poll(() => replacement!.retainedCounts()).toEqual(zero);
    } finally { replacement?.close(); await f.close(); }
  }, 120000);
  it("actual auxiliary Models inference runs native used=true barrier then poisons final publication before auth/network", async () => {
    const f = await fixture(true); try {
      f.start(); expect(await f.settled()).toMatchObject({ checks: 1, errors: 1 });
      expect(f.stats()).toMatchObject({ markers: 1, inferenceChecks: 1, executes: 1, hooks: 0 });
      expect((await f.runtime.engine.getTask(f.api().taskId, bg))?.modelOperation?.used).toBe(true);
      await expect.poll(() => f.authority.retainedCounts()).toEqual(zero);
    } finally { await f.close(); }
  }, 120000);
  it("guards actual native serialization with same private owner and original source", async () => {
    const f = await fixture(); try {
      f.start(); await f.waitHook(); const proof = await f.authority.proveTask(f.api(), bg); let serialized = false;
      f.arm(() => {
        serialized = true; f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.selectedCwd, f.row.id);
        f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.paths.workspaceDir, f.row.id);
      });
      await expect(f.runtime.engine.commit(async tx => {
        expect(await tx.guardModelPublication(f.api().taskId)).toBe(true); await proof.assertExecutionScope(tx); (await tx.doc(f.Probe)).n = 2;
      }, bg)).rejects.toThrow();
      expect(serialized).toBe(true); expect((await f.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(1);
      expect(await f.settled()).toMatchObject({ errors: 1 });
    } finally { await f.close(); }
  }, 120000);
});
