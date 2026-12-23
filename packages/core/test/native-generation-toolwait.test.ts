// ALL UNRUN. Real generation + model-issued ToolTask + independent actual native
// judge + actual policy/SQLite permission receipt. ONLY provider outputs synthetic.
import { expect, it } from "vitest";
import { generationWaitFixture, bg } from "./native-generation-toolwait.fixture.js";

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

it("accepted generation DATA survives >1250ms permission wait with BOTH original generation budgets 1000ms, then NEW native inference", async () => {
  const f = await generationWaitFixture({ pauseJudge: true });
  const run = await f.startModel();
  await f.entered.promise;
  const judge = await f.judgeTask();
  const { caller, tool, generation, assistant } = await f.parent();
  const original = f.probe.owners.find(o => o.id === generation.id)!;
  const judgeOwner = f.probe.owners.find(o => o.id === judge.id)!;
  expect(original.purpose).toBe("generation");
  expect(original.lifetimeMs).toBe(1000); // real kernel input forwarded unchanged to NativeModels
  expect(judgeOwner.lifetimeMs).toBe(1000);
  expect(judge.owner).toBe(caller.id);
  expect(judgeOwner.models).not.toBe(caller.models);
  expect(original.models).not.toBe(caller.models);
  expect(tool.modelOperation).toEqual({ used: false });
  expect(generation.modelOperation).toMatchObject({ used: true, accepted: {
    version: 1, taskId: generation.id, conversationId: generation.conversationId, assistant: assistant!.id, kind: "tools",
  } });
  expect(generation.state.status).toBe("waiting");
  expect(original.signal.aborted).toBe(true); // actual NativePrivateAuthority + NativeModels I/O retired
  expect(caller.signal.aborted).toBe(false);
  expect(() => f.current.privateAuthority.assertTask(generation.id, original.models)).toThrow();
  const disposal = f.probe.events.filter(e => e.id === generation.id);
  expect(disposal.filter(e => e.kind === "dispose")).toHaveLength(1);
  expect(disposal.at(-1)?.kind).toBe("disposed");
  expect(disposal.at(-3)?.kind).toBe("current"); // last actual synchronous final owner guard, before disposal
  f.release.resolve();
  const permission = await f.pendingPermission(); // real kernel pending permission, not a synthetic grant
  const pendingAt = performance.now();
  await delay(1300);
  expect(performance.now() - pendingAt).toBeGreaterThan(1250);
  expect((await f.current.runtime.engine.getTask(generation.id, bg))?.state.status).toBe("waiting");
  expect((await f.current.runtime.engine.getTask(caller.id, bg))?.modelOperation).toEqual({ used: false });
  expect(caller.signal.aborted).toBe(false);
  expect(judgeOwner.signal.aborted).toBe(true);
  expect(f.probe.owners.filter(o => o.id === generation.id)).toHaveLength(1);
  expect(f.used).not.toContain(caller.id);
  await f.current.runtime.decide(f.row.id, permission, "allow");
  expect((await run.result).status).toBe("done");
  await f.conversation.waitForIdle(bg);
  const entries = (await f.conversation.entries({ order: "ascending" }, 100, undefined, bg)).items;
  const result = entries.find(e => e.model?.some(m => m.role === "toolResult" && m.toolCallId === run.callId));
  expect(result?.model?.[0]).toMatchObject({ role: "toolResult", isError: false });
  const answer = entries.find(e => JSON.stringify(e.model).includes("FRESH_SUCCESSOR_RESPONSE"));
  expect(answer).toBeDefined();
  expect(answer!.byTaskId).not.toBe(generation.id);
  const successor = f.probe.owners.find(o => o.id === answer!.byTaskId)!;
  expect(successor.purpose).toBe("generation");
  expect(successor.lifetimeMs).toBe(1000);
  expect(successor.models).not.toBe(original.models);
  expect(f.used).toContain(successor.id);
  expect(f.used.filter(id => id === generation.id)).toHaveLength(1);
  expect(f.used).not.toContain(caller.id);
  expect(f.policyCalls.filter(p => p.call.id === run.callId).map(p => p.phase)).toEqual(["initial", "after-approval", "execution"]);
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
  expect(f.probe.owners.every(o => o.signal.aborted)).toBe(true);
}, 15000);

it("actual Stop still cancels accepted DATA and a genuine pending permission", async () => {
  const f = await generationWaitFixture();
  const run = await f.startModel(); await f.pendingPermission();
  const { generation, caller } = await f.parent();
  expect(f.probe.owners.find(o => o.id === generation.id)?.signal.aborted).toBe(true);
  await f.conversation.abort(bg);
  await run.result; await f.conversation.waitForIdle(bg);
  expect((await f.current.runtime.engine.getTask(caller.id, bg))?.state.status).toBe("terminal");
  expect(f.count().executed).toBe(0);
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
}, 15000);

it("late real Models references refuse after successful native assistant acceptance; afterTools denial remains poisoned", async () => {
  let lateDenied = false;
  let useRetained: (() => Promise<string>) | undefined;
  const f = await generationWaitFixture({ hooks: { beforeRequest(_request, api) {
    const models = api.models, model = models.getModels()[0];
    if (!model) throw new Error("Synthetic chat model absent");
    useRetained = async () => (await models.complete(model, { messages: [] })).stopReason;
    return undefined;
  }, afterTools(_assistant, _results, api) {
    try { void api.models; } catch { lateDenied = true; } // actual HookApi, no API-shaped test doubles
  } } });
  const run = await f.startModel(); const permission = await f.pendingPermission();
  const { generation } = await f.parent();
  if (!useRetained) throw new Error("Actual retained generation Models absent");
  expect(["error", "aborted"]).toContain(await useRetained());
  expect(f.probe.owners.filter(o => o.id === generation.id)).toHaveLength(1);
  await f.current.runtime.decide(f.row.id, permission, "allow");
  await run.result; await f.conversation.waitForIdle(bg);
  expect(lateDenied).toBe(true);
  expect(f.probe.owners.filter(o => o.purpose === "generation")).toHaveLength(1);
  const ended = await f.current.runtime.engine.getTask(generation.id, bg);
  expect(ended?.state.status).toBe("terminal");
  if (ended?.state.status === "terminal") expect(ended.state.outcome.status).not.toBe("completed");
}, 15000);

it("1007 actual generated judge/permission/successor lifetimes retire captures (cold IDs/DATA may remain)", { tags: ["stress"], timeout: 300_000 }, async () => {
  const f = await generationWaitFixture();
  for (let i = 0; i < 1007; i++) {
    const run = await f.startModel(); const permission = await f.pendingPermission();
    const { generation, caller } = await f.parent();
    expect(generation.modelOperation?.used).toBe(true);
    expect((await f.current.runtime.engine.getTask(caller.id, bg))?.modelOperation).toEqual({ used: false });
    await f.current.runtime.decide(f.row.id, permission, "allow");
    await run.result; await f.conversation.waitForIdle(bg);
    expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
    expect(f.probe.owners.every(o => o.signal.aborted)).toBe(true);
    expect(f.count().runningProvider).toBe(0);
    expect(Reflect.get(Reflect.get(f.current.runtime.engine, "modelOperations"), "sizes")).toEqual({ slots: 0, accepted: 0, denied: 0, pending: 0, recovered: 0 });
    // Test instrumentation itself must not retain Models for all 1007 iterations.
    f.probe.owners.length = 0; f.probe.events.length = 0;
    f.factory.length = 0; f.used.length = 0; f.policyCalls.length = 0;
  }
  expect(f.count()).toEqual({ classifications: 1007, executed: 1007, runningProvider: 0 });
});
