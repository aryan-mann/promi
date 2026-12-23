// UNRUN. Reuses the real SQLite/native/private/root/policy issuer, never map injection,
// captured registration callbacks, substitute Models or a permissive verdict.
import { expect, it } from "vitest";
import { context, defineExtension, defineTask } from "@promi/runtime/native";
import { bg, fixture, gate } from "./native-permission-judge-owner.fixture.js";
function guard(f: Awaited<ReturnType<typeof fixture>>) {
  const value = f.current.runtime.pluginBindings().registry.snapshot().extension("promi.permissions");
  if (!value) throw new Error("Actual guard missing"); return value;
}
async function drained(f: Awaited<ReturnType<typeof fixture>>) {
  await f.current.runtime.engine.waitForIdle(bg);
  expect((await f.current.runtime.engine.inspect(bg)).tasks).toEqual([]);
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
}
it("refreshes the SAME drained judge owner after a real registry replacement and preserves successful policy execution", async () => {
  const f = await fixture({ choice: "allow" });
  const first = await f.start(); await first.result; await drained(f);
  const judge = f.current.judges, old = f.current.runtime.capturePermissionRegistration(guard(f));
  f.current.runtime.install(defineExtension({ name: "test.native-plugin-publication" }));
  expect(() => old.assertCurrent()).toThrow();
  const next = guard(f);
  expect(() => judge.bind(f.current.runtime.engine, next)).toThrow(); // initial bind stays one-shot
  await judge.refreshDrainedBinding(f.current.runtime.engine, next);
  const second = await f.start(); const result = await second.result; await drained(f);
  expect(JSON.stringify(result)).toContain("ORIGINAL_ROOT_RESULT");
  expect(f.current.judges).toBe(judge); expect(f.count()).toMatchObject({ classifications: 2, executed: 2, runningProvider: 0 });
}, 15000);
it("refuses while a genuine private judge flight and caller admission remain live, then refreshes only after join", async () => {
  const f = await fixture({ choice: "allow", pauseJudge: true });
  const run = await f.start(); await f.entered.promise;
  expect(f.current.judges.active).toEqual({ callers: 1, judges: 1 });
  await expect(f.current.judges.refreshDrainedBinding(f.current.runtime.engine, guard(f))).rejects.toThrow();
  expect(f.count().runningProvider).toBe(1);
  f.release.resolve(); await run.result; await drained(f);
  await f.current.judges.refreshDrainedBinding(f.current.runtime.engine, guard(f));
}, 15000);
it("refuses a genuine pending human permission after its judge flight has finished", async () => {
  const f = await fixture({ choice: "ask" }); const run = await f.start();
  const pending = await f.pendingPermission();
  expect(f.current.judges.active.callers).toBe(1); expect(f.current.judges.active.judges).toBe(0);
  await expect(f.current.judges.refreshDrainedBinding(f.current.runtime.engine, guard(f))).rejects.toThrow();
  await f.current.runtime.decide(f.row.id, pending, "deny"); await run.result; await drained(f);
  await f.current.judges.refreshDrainedBinding(f.current.runtime.engine, guard(f));
}, 15000);
it("refuses an unrelated real pending task even with no admissions, flights or permission attempts", async () => {
  const f = await fixture();
  const hold = gate();
  const task = defineTask<null, { phase: "run" }, null>({ name: "test.pending-rebind-blocker", version: 1, initial: () => ({ phase: "run" }),
    phases: { run: async (_t, r, ctx) => { await context.awaitWithContext(hold.promise, ctx); await r.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx); } },
    abort: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
  });
  f.current.runtime.install(defineExtension({ name: "test.rebind-blocker", tasks: [task] }));
  const id = await f.conversation.commit(tx => tx.createTask(task, null, { ownership: { kind: "conversation" } }), bg);
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
  await expect(f.current.judges.refreshDrainedBinding(f.current.runtime.engine, guard(f))).rejects.toThrow();
  await f.current.runtime.engine.abortTask(id, bg); await f.current.runtime.engine.waitForTask(id, bg); await drained(f);
  await f.current.judges.refreshDrainedBinding(f.current.runtime.engine, guard(f));
}, 15000);
it("rejects foreign Harness, same-name guard and replaced owner extension without changing the binding", async () => {
  const f = await fixture(), peer = await fixture();
  await expect(f.current.judges.refreshDrainedBinding(peer.current.runtime.engine, guard(peer))).rejects.toThrow();
  await expect(f.current.judges.refreshDrainedBinding(f.current.runtime.engine, defineExtension({ name: "promi.permissions" }))).rejects.toThrow();
  await f.current.judges.refreshDrainedBinding(f.current.runtime.engine, guard(f));
  f.current.runtime.install(defineExtension({ name: f.current.judges.extension.name }));
  await expect(f.current.judges.refreshDrainedBinding(f.current.runtime.engine, guard(f))).rejects.toThrow();
}, 15000);
