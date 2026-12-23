// UNRUN. Actual nativeScheduleProduct/createSchedules/Harness observations + SQLite,
// SessionStore, policy/config/trust owners and real ready/forkProduct. The HostCheck
// is a synthetic metadata phase gate; assertModel is an explicit NO-INFERENCE
// readiness policy. No QuickJS, selected execution, private Models/Vault authority,
// or guarded parent-outcome/delivery adoption is claimed by these lease tests.
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { createModels } from "@promi/runtime/models";
import { PromiRuntime, createSchedules, ConversationDirectory, type HostCheck, type HostCheckScope, type ScheduleCheckLease, type Schedule } from "@promi/runtime";
import { context, AgentDoc, defineDoc, defineTask, defineExtension, type SetTimer } from "@promi/runtime/native";
import { openNodeSqliteStorage } from "@promi/runtime/node";
import { describe, expect, it, vi } from "vitest";
import { nativeScheduleProduct, type NativeScheduleHost } from "../src/core/scheduling/schedule-view.js";
import { type NativeScheduleSourceOwners } from "../src/core/scheduling/schedule-lease.js";
import { SessionStore } from "../src/core/chats/session-store.js";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";
import { ProductChat, ready, rowIdentity, forkProduct, hash } from "../src/core/system/product-tools/state.js";
import { HistoryImports } from "../src/core/chats/history-intent.js";
const bg = context.BACKGROUND_CONTEXT;
class Clock {
  time = 1700000000000;
  now = () => this.time;
  timers = new Set<{ at: number; call: () => void }>();
  setTimer: SetTimer = (call, delay) => { const timer = { at: this.time + delay, call }; this.timers.add(timer); return () => { this.timers.delete(timer); }; };
  advance(ms: number) { this.time += ms; for (const timer of [...this.timers]) if (timer.at <= this.time) { this.timers.delete(timer); timer.call(); } }
}
// Real background native child used solely to prove irrelevant child status changes
// do not self-revoke the root projection. It executes no tool/model/private work.
const Child = defineTask<{ at: number }, { phase: "sleep" } | { phase: "done" }, null>({
  name: "test.schedule-lease-child", version: 1, initial: () => ({ phase: "sleep" }),
  phases: { sleep: (t, r, ctx) => r.sleepUntil(t.input.at, { phase: "done" }, ctx), done: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx) },
  abort: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
async function fixture(input: { owners?: "missing" | "wrong-db"; retained?: boolean; match?: boolean; replaceAfterResult?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "promi-schedule-lease-"));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  for (const dir of requiredDirectories(paths)) await mkdir(dir, { recursive: true });
  const extra = join(root, "extra-trusted"); await mkdir(extra);
  const store = SessionStore.load(paths.databaseFile), policies = new ToolPolicyStore(paths.databaseFile);
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const trustedDirectories = new TrustedDirectories(paths, {}), sql = new DatabaseSync(paths.databaseFile);
  const owners: NativeScheduleSourceOwners = { store, policies, config, trustedDirectories, databaseFile: input.owners === "wrong-db" ? join(root, "not-product.sqlite") : paths.databaseFile };
  const clock = new Clock(), runs: { scope: HostCheckScope; finish(): void }[] = [];
  const leases: ScheduleCheckLease[] = [], phaseEvents: string[] = [];
  let schedules!: ReturnType<typeof createSchedules>;
  let rebind: ReturnType<typeof forkProduct> | undefined;
  const check: HostCheck = { version: "metadata-lease-v1", replay: "safe", async run(_args, _ctx, signal, scope) {
    await new Promise<void>((resolve, reject) => {
      const abort = () => { signal.removeEventListener("abort", abort); reject(new Error("Metadata phase cancelled")); };
      runs.push({ scope, finish() { signal.removeEventListener("abort", abort); resolve(); } });
      signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort();
    });
    return input.match ?? false;
  } };
  let admitting = true;
  const host: NativeScheduleHost = { row: id => store.get(id), sourceOwners: input.owners === "missing" ? undefined : owners,
    assertAdmission() { if (!admitting) throw new Error("Metadata fixture is draining"); },
    // Explicit synthetic passive readiness rule, zero inference/private account I/O.
    async assertModel(tx, selected) { if ((await tx.doc(AgentDoc, selected)).model) throw new Error("Metadata fixture forbids model inference"); } };
  if (input.retained) check.open = async (scope, ctx, signal) => {
    // Actual concrete metadata lease; only the check BODY is synthetic. This is
    // parent-writer plumbing evidence, not selected VM/private task acceptance.
    const lease = await schedules.acquireUntilCheckLease(scope, ctx); leases.push(lease);
    return {
      signal: lease.signal, accepted: lease.accepted,
      run: args => check.run(args, ctx, signal, scope),
      assertCurrent() { phaseEvents.push("current"); lease.assertCurrent(); },
      async assertTx(tx) { phaseEvents.push("transaction"); await lease.assertTx(tx); (await tx.doc(Probe)).n = 99; },
      async dispose() {
        phaseEvents.push("dispose"); lease.dispose();
        // Real post-writer native action, completed before the next task phase.
        // Never called from an observer, final guard or transaction callback.
        if (input.replaceAfterResult) { rebind = replace(); await rebind; }
      },
    };
  };
  const product = nativeScheduleProduct(host);
  schedules = createSchedules({ product, checks: { metadata: check } });
  const runtime = await PromiRuntime.open(await openNodeSqliteStorage(join(root, "native.sqlite")), {
    extensions: [schedules.extension, defineExtension({ name: "test.schedule-lease-child", tasks: [Child] })],
    models: createModels(), policy: () => ({ kind: "deny", revision: "metadata-only" }),
    now: clock.now, setTimer: clock.setTimer, settings: { compaction: { enabled: false }, retry: { maxRetries: 0 } },
  });
  runtime.bindLifecycle(schedules);
  const row = store.upsert({ id: "chat", kind: "chat", sessionFile: "", title: "Metadata lease", cwd: paths.workspaceDir, createdAt: clock.now(), updatedAt: clock.now() });
  const source = await runtime.create(row.id, { cwd: paths.workspaceDir });
  await source.commit(async tx => {
    Object.assign(await tx.doc(ProductChat, source.id), { phase: "ready", publicId: row.id, rowIdentity: rowIdentity(row) });
    await ready(tx, source.id, row.id, rowIdentity(row));
  }, bg);
  const spec: Schedule = { kind: "until", requestId: "metadata", title: "Lease", reminder: "Metadata only", at: clock.now() + 1000,
    everyMs: 300000, maxChecks: 2, timeoutMs: 60000, check: "metadata", version: check.version, args: null };
  const task = await schedules.schedule(source.id, spec);
  await expect.poll(async () => (await runtime.engine.getTask(task, bg))?.state.status).toBe("sleeping");
  let serial = 0;
  const replace = () => forkProduct(runtime, row.id, rowIdentity(row), { publicId: row.id, rowIdentity: rowIdentity(row), replace: true,
    change: { cwd: paths.workspaceDir }, creation: hash({ leaseRewind: ++serial }) });
  const selected = await replace();
  clock.advance(1000); runtime.resume(); await expect.poll(() => runs.length).toBe(1);
  let serialize: (() => void) | undefined;
  const Probe = defineDoc<{ n: number }>({ kind: "test.schedule-lease-serialization", version: 1, scope: "session",
    initial: () => ({ n: 0 }), checkpointWhen() { const action = serialize; serialize = undefined; action?.(); return true; } });
  // Seed the actual base before arming UPDATE serialization. Separate awaited
  // native commits: no createTask->doc read, no ignored toJSON surrogate.
  await runtime.engine.commit(async tx => { (await tx.doc(Probe)).n = 1; }, bg);
  await runtime.engine.commit(async tx => { expect((await tx.doc(Probe)).n).toBe(1); }, bg);
  return { root, paths, extra, sql, store, policies, config, trustedDirectories, host, product, schedules, runtime, clock,
    source, selected, row, spec, task, runs, replace, Probe, phaseEvents, rebinding: () => rebind,
    async lease(scope = runs.at(-1)!.scope) { const lease = await schedules.acquireUntilCheckLease(scope, bg); leases.push(lease); return lease; },
    arm(action: () => void) { serialize = action; },
    async close() {
      for (const lease of leases) lease.dispose();
      try { await schedules.cancel(source.id, spec.requestId); }
      finally { admitting = false; await runtime.close(); sql.close(); config.close(); policies.close(); store.close(); await rm(root, { recursive: true, force: true }); }
    },
  };
}

describe("actual native schedule phase lease (UNRUN)", () => {
  it("retains detached actual selected/source identity; supplied-Tx/final assertions never reenter Harness; normal child status is irrelevant", async () => {
    const f = await fixture(); try {
      const lease = await f.lease();
      expect(lease.accepted.scope.binding).toEqual({ source: f.source.id, publicId: f.row.id, identity: rowIdentity(f.row) });
      expect(lease.accepted.selectedConversationId).toBe(f.selected.id);
      expect(Object.isFrozen(lease.accepted.scope.binding)).toBe(true);
      expect(await f.runtime.publicIdentity(f.source.id)).toBeUndefined();
      expect(lease.assertCurrent()).toBeUndefined();
      const calls = vi.spyOn(f.runtime.engine, "commit"), snapshots = vi.spyOn(f.runtime.engine, "snapshot"), tasks = vi.spyOn(f.runtime.engine, "getTask");
      try {
        await f.runtime.engine.commit(async tx => {
          const n = calls.mock.calls.length, s = snapshots.mock.calls.length, t = tasks.mock.calls.length;
          await lease.assertTx(tx);
          (await tx.doc(f.Probe)).n = 2;
          expect(calls.mock.calls.length).toBe(n); expect(snapshots.mock.calls.length).toBe(s); expect(tasks.mock.calls.length).toBe(t);
        }, bg, { beforeCommit: () => { const n = calls.mock.calls.length; lease.assertCurrent(); expect(calls.mock.calls.length).toBe(n); } });
      } finally { calls.mockRestore(); snapshots.mockRestore(); tasks.mockRestore(); }
      expect((await f.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(2);
      const child = await f.runtime.engine.commit(tx => tx.createTask(Child, { at: f.clock.now() + 10 }, { conversationId: f.source.id, ownership: { kind: "task", taskId: f.task } }), bg);
      await expect.poll(async () => (await f.runtime.engine.getTask(child, bg))?.state.status).toBe("sleeping");
      lease.assertCurrent(); f.clock.advance(10); await f.runtime.engine.waitForTask(child, bg); lease.assertCurrent();
    } finally { await f.close(); }
  });

  it("revokes on actual forkProduct selected replacement, with no archived alias grant", async () => {
    const f = await fixture(); try {
      const lease = await f.lease(); await f.replace();
      expect(lease.signal.aborted).toBe(true); expect(() => lease.assertCurrent()).toThrow("revoked");
      await expect(f.runtime.engine.commit(tx => lease.assertTx(tx), bg)).rejects.toThrow("revoked");
      expect(await f.runtime.publicIdentity(f.source.id)).toBeUndefined();
    } finally { await f.close(); }
  });

  it("retains adoption during unfinished acquisition; actual native observations are not rebaselined after Directory ABA", async () => {
    const f = await fixture();
    let seen!: () => void, open!: () => void;
    const attached = new Promise<void>(resolve => { seen = resolve; }), release = new Promise<void>(resolve => { open = resolve; });
    const actual = f.runtime.engine.observeTaskGraph.bind(f.runtime.engine);
    // Synchronization wrapper ONLY: forward the actual observer to actual Harness,
    // delay return of its genuine handle. No fake graph/observation/source authority.
    const spy = vi.spyOn(f.runtime.engine, "observeTaskGraph").mockImplementation(async (observer, ctx) => {
      const observation = await actual(observer, ctx); seen(); await release; return observation;
    });
    try {
      const result = f.lease().then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
      await attached;
      const other = await f.runtime.create("acquisition-other", { cwd: f.paths.workspaceDir });
      await f.runtime.engine.commit(async tx => { (await tx.doc(ConversationDirectory)).chats.find(c => c.publicId === f.row.id)!.id = other.id; }, bg);
      await f.runtime.engine.commit(async tx => { (await tx.doc(ConversationDirectory)).chats.find(c => c.publicId === f.row.id)!.id = f.selected.id; }, bg);
      open(); const outcome = await result;
      expect(outcome.value).toBeUndefined(); expect(outcome.error).toBeInstanceOf(Error);
    } finally { open(); spy.mockRestore(); await f.close(); }
  });

  it("never rebaselines Directory A->B->A; observes actual native adoption incarnations", async () => {
    const f = await fixture(); try {
      const lease = await f.lease(), other = await f.runtime.create("other", { cwd: f.paths.workspaceDir });
      await f.runtime.engine.commit(async tx => { (await tx.doc(ConversationDirectory)).chats.find(c => c.publicId === f.row.id)!.id = other.id; }, bg);
      await f.runtime.engine.commit(async tx => { (await tx.doc(ConversationDirectory)).chats.find(c => c.publicId === f.row.id)!.id = f.selected.id; }, bg);
      expect(() => lease.assertCurrent()).toThrow("revoked"); expect(lease.signal.aborted).toBe(true);
    } finally { await f.close(); }
  });

  it.each(["selected-ready", "source-ready", "archives", "agent", "history"] as const)("revokes real native %s mutation including restoration", async what => {
    const f = await fixture(); try {
      const lease = await f.lease();
      if (what === "agent") {
        await f.runtime.engine.commit(async tx => { (await tx.doc(AgentDoc, f.selected.id)).cwd = f.extra; }, bg);
        await f.runtime.engine.commit(async tx => { (await tx.doc(AgentDoc, f.selected.id)).cwd = f.paths.workspaceDir; }, bg);
      } else if (what === "history") {
        await f.runtime.engine.commit(async tx => { (await tx.doc(HistoryImports)).items.push({ publicId: f.row.id, rowIdentity: rowIdentity(f.row), hash: "metadata-mutated", selected: null,
          source: "metadata-test", sourceSessionFile: "", bytes: 0, root: f.source.id, active: f.selected.id, phase: "reconciled" }); }, bg);
        await f.runtime.engine.commit(async tx => { (await tx.doc(HistoryImports)).items = []; }, bg);
      } else if (what === "archives") {
        await f.runtime.engine.commit(async tx => { (await tx.doc(ProductChat, f.selected.id)).archives = []; }, bg);
        await f.runtime.engine.commit(async tx => { (await tx.doc(ProductChat, f.selected.id)).archives = [f.source.id]; }, bg);
      } else {
        const id = what === "source-ready" ? f.source.id : f.selected.id;
        await f.runtime.engine.commit(async tx => { (await tx.doc(ProductChat, id)).phase = "preparing"; }, bg);
        await f.runtime.engine.commit(async tx => { (await tx.doc(ProductChat, id)).phase = "ready"; }, bg);
      }
      expect(() => lease.assertCurrent()).toThrow("revoked"); expect(lease.signal.aborted).toBe(true);
    } finally { await f.close(); }
  });

  it("rejects retirement/recreation of a native observation incarnation even with identical history value", async () => {
    const f = await fixture(); try {
      const lease = await f.lease();
      const before = await f.runtime.engine.snapshot(HistoryImports, bg);
      await f.runtime.engine.commit(tx => tx.retireDoc(HistoryImports), bg);
      await f.runtime.engine.commit(async tx => { (await tx.doc(HistoryImports)).items = []; }, bg);
      expect(await f.runtime.engine.snapshot(HistoryImports, bg)).toEqual(before);
      expect(lease.signal.aborted).toBe(true); expect(() => lease.assertCurrent()).toThrow("revoked");
    } finally { await f.close(); }
  });

  it.each(["row-aba", "policy-aba", "config", "trust"] as const)("uses concrete SQL/config/trust incarnation: %s", async what => {
    const f = await fixture(); try {
      const lease = await f.lease();
      if (what === "row-aba") {
        f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.extra, f.row.id);
        f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.paths.workspaceDir, f.row.id);
      } else if (what === "policy-aba") {
        const row = f.sql.prepare("SELECT document FROM security_policy_settings WHERE id=1").get();
        if (typeof row?.document !== "string") throw new Error("Missing actual policy document");
        f.sql.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run('{"aba":"transient"}');
        f.sql.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(row.document);
      } else if (what === "config") f.config.update({ timezone: "America/New_York" });
      else f.trustedDirectories.add(f.extra, "read");
      expect(() => lease.assertCurrent()).toThrow("revoked"); expect(lease.signal.aborted).toBe(true);
    } finally { await f.close(); }
  });

  it("rejects missing/unknown/wrong-DB owners without downgrading standalone admission to a ready lease", async () => {
    for (const owners of ["missing", "wrong-db"] as const) {
      const f = await fixture({ owners }); try {
        expect(f.schedules.productBound).toBe(true); // Actual schedule admission still succeeded.
        await expect(f.lease()).rejects.toThrow("lease");
      } finally { await f.close(); }
    }
    const f = await fixture(); try {
      const scope = f.runs[0]!.scope;
      const accepted = await f.runtime.engine.commit(tx => f.schedules.readUntilCheckTx(tx, scope), bg);
      // Even a callback delegating to the real reader is NOT the nominal handoff
      // issued by the actual factory. Caller-supplied DTO/callback cannot acquire.
      await expect(f.product.acquireCheckLease!({ engine: f.runtime.engine, accepted,
        read: tx => f.schedules.readUntilCheckTx(tx, scope) }, bg)).rejects.toThrow("handoff");
      const actualAcquire = f.product.acquireCheckLease, otherProduct = nativeScheduleProduct(f.host);
      f.product.acquireCheckLease = (request, ctx) => otherProduct.acquireCheckLease!(request, ctx);
      try { await expect(f.lease()).rejects.toThrow("handoff"); }
      finally { f.product.acquireCheckLease = actualAcquire; }
      // Real owners exist, but an unknown prerequisite must not be structurally
      // accepted. No collaborator-shaped object is cast to an authority here.
      f.host.sourceOwners = undefined;
      await expect(f.lease()).rejects.toThrow("lease");
      const forged = { ...f.runs[0]!.scope, targetConversationId: f.source.id };
      await expect(f.schedules.acquireUntilCheckLease(forged, bg)).rejects.toThrow("target mismatch");
    } finally { await f.close(); }
  });

  it("retains the actual source through native child cleanup and parent result acceptance, then disposes", async () => {
    const f = await fixture({ retained: true }); try {
      f.runs[0]!.finish();
      await expect.poll(async () => (await f.runtime.engine.getTask(f.task, bg))?.state.status).toBe("sleeping");
      const root = await f.runtime.engine.getTask(f.task, bg);
      expect(root?.state.status).toBe("sleeping");
      if (root?.state.status !== "sleeping") throw new Error("Actual native counter publication was not accepted");
      expect(root.state.checkpoint).toMatchObject({ phase: "prepare", checks: 1, errors: 0 });
      expect((await f.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(99);
      expect(f.phaseEvents.filter(event => event === "transaction")).toHaveLength(1);
      expect(f.phaseEvents.at(-1)).toBe("dispose");
      expect(f.phaseEvents.indexOf("transaction")).toBeLessThan(f.phaseEvents.indexOf("dispose"));
    } finally { await f.close(); }
  });

  it("does not deliver accepted check evidence to a later real selected conversation", async () => {
    const f = await fixture({ retained: true, match: true, replaceAfterResult: true }); try {
      f.runs[0]!.finish();
      const root = await f.runtime.engine.waitForTask(f.task, bg);
      const pending = f.rebinding();
      if (!pending) throw new Error("Actual post-acceptance rebind did not run");
      const selected = await pending;
      expect(selected.id).not.toBe(f.selected.id);
      expect((await f.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(99); // Parent result WAS accepted.
      expect(root.state.outcome.status).not.toBe("completed");
      for (const conversationId of [f.selected.id, selected.id]) {
        const entries = await f.runtime.engine.commit(tx => tx.scanEntries({ conversationId }, 100), bg);
        expect(entries.items.some(entry => entry.kind === "promi.scheduled-return")).toBe(false);
      }
    } finally { await f.close(); }
  });

  it("rejects the ACTUAL parent result writer after real serialization SQL ABA, not merely the child output", async () => {
    const f = await fixture({ retained: true, match: true }); try {
      let serialized = false;
      f.arm(() => {
        serialized = true;
        f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.extra, f.row.id);
        f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.paths.workspaceDir, f.row.id);
      });
      f.runs[0]!.finish();
      const root = await f.runtime.engine.waitForTask(f.task, bg);
      expect(serialized).toBe(true);
      expect(root.state.outcome.status).not.toBe("completed");
      expect((await f.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(1);
      expect(f.phaseEvents.at(-1)).toBe("dispose");
      const entries = await f.runtime.engine.commit(tx => tx.scanEntries({ conversationId: f.selected.id }, 100), bg);
      expect(entries.items.some(entry => entry.kind === "promi.scheduled-return")).toBe(false);
    } finally { await f.close(); }
  });

  it("rolls back actual native serialization after source SQL ABA; checkpoint base is seeded before arming", async () => {
    const f = await fixture(); try {
      const lease = await f.lease(); let serialized = false;
      f.arm(() => {
        serialized = true;
        f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.extra, f.row.id);
        f.sql.prepare("UPDATE chats SET cwd=? WHERE id=?").run(f.paths.workspaceDir, f.row.id);
      });
      await expect(f.runtime.engine.commit(async tx => {
        await lease.assertTx(tx);
        (await tx.doc(f.Probe)).n = 99;
      }, bg)).rejects.toThrow("revoked");
      expect(serialized).toBe(true);
      expect((await f.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(1);
      expect(lease.signal.aborted).toBe(true);
    } finally { await f.close(); }
  });

  it("dispose is permanent for that lease; a later real check scope gets an independent lease", async () => {
    const f = await fixture(); try {
      const first = await f.lease();
      // Phase-scoped by design: the parent must guard its actual outcome writer
      // before releasing. This fixture exercises phase retention, not that missing
      // parent publication integration (owned by the next adoption step).
      f.runs[0]!.finish();
      await expect.poll(async () => (await f.runtime.engine.getTask(f.task, bg))?.state.status).toBe("sleeping");
      expect(first.signal.aborted).toBe(true); first.dispose(); first.dispose();
      expect(() => first.assertCurrent()).toThrow("revoked");
      await expect(f.runtime.engine.commit(tx => first.assertTx(tx), bg)).rejects.toThrow("revoked");
      f.clock.advance(300000); f.runtime.resume(); await expect.poll(() => f.runs.length).toBe(2);
      const second = await f.lease(); expect(second.accepted.scope.check).toBe(2); second.assertCurrent();
      second.dispose(); expect(() => second.assertCurrent()).toThrow("revoked");
      await expect(f.runtime.engine.commit(tx => second.assertTx(tx), bg)).rejects.toThrow("revoked");
    } finally { await f.close(); }
  });
});
