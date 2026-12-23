// UNRUN. Genuine native generation/task guards; only provider outputs are synthetic.
import { expect, it } from "vitest";
import { defineExtension } from "@promi/runtime/native";
import { bg, fixture } from "./native-permission-judge-owner.fixture.js";

it("same-name replacement cannot be bound or installed as the genuine lifecycle guard", async () => {
  const f = await fixture({ modelIssued: true, spoofBind: true });
  const registry = f.current.runtime.pluginBindings().registry;
  const original = registry.snapshot().extension("promi.permissions")!;
  const impostor = defineExtension({ name: "promi.permissions" });
  expect(() => f.current.runtime.capturePermissionRegistration(impostor)).toThrow();
  expect(() => registry.install(impostor)).toThrow();
  expect(registry.snapshot().extension("promi.permissions")).toBe(original);
  f.current.runtime.capturePermissionRegistration(original).assertCurrent();
  const run = await f.startModel(); const permission = await f.pendingPermission();
  await f.current.runtime.decide(f.row.id, permission, "allow"); await run.result; await f.conversation.waitForIdle(bg);
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
});

it("actual generation cancellation joins its model ToolTask and independent classifier child", async () => {
  const f = await fixture({ modelIssued: true, pauseJudge: true }); const run = await f.startModel(); await f.entered.promise;
  const caller = f.actual(), judge = await f.judgeTask();
  await f.conversation.abort(bg); await run.result; await f.conversation.waitForIdle(bg);
  expect((await f.current.runtime.engine.getTask(caller.id, bg))?.state.status).toBe("terminal");
  expect((await f.current.runtime.engine.getTask(judge.id, bg))?.state.status).toBe("terminal");
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
  expect(caller.signal.aborted).toBe(true);
  expect(f.factory.find(o => o.id === judge.id)?.signal.aborted).toBe(true);
});
