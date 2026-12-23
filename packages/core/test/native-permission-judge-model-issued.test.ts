// UNRUN. Native generation/model-issued ToolTasks, not hand-written assistant entries.
// Both chat and classifier outputs are explicitly SYNTHETIC, no HTTP/paid provider.
// Reuses every original store/authority/task path; original nested tests stay intact.
import { expect, it } from "vitest";
import { canonical } from "@promi/runtime";
import { defineExtension, ToolTask } from "@promi/runtime/native";
import { bg, fixture } from "./native-permission-judge-owner.fixture.js";

async function transcript(f: Awaited<ReturnType<typeof fixture>>) {
  return (await f.conversation.entries({ order: "descending" }, 100, undefined, bg)).items;
}
async function text(f: Awaited<ReturnType<typeof fixture>>) { return JSON.stringify(await transcript(f)); }

it.each([undefined, "prepare", "hook"] as const)("native generation accepts independently judged model-issued call and %s final-argument transformation", async transform => {
  const f = await fixture({ modelIssued: true, pauseJudge: true, transform, spoofBind: true });
  const run = await f.startModel(); await f.entered.promise;
  const caller = f.actual(), judge = await f.judgeTask();
  const task = await f.current.runtime.engine.getTask(caller.id, bg);
  if (!task || typeof task.input !== "object" || task.input === null || Array.isArray(task.input) || task.input.kind !== "model") throw new Error("Not a genuine native model ToolTask");
  expect(task.input.call).toBeUndefined(); expect(task.input.callId).toBe(run.callId);
  const assistantId = task.input.assistant;
  const entry = (await transcript(f)).find(e => e.id === assistantId);
  expect(entry?.byTaskId).toBe(task.owner); expect(entry?.conversationId).toBe(caller.conversation);
  const message = entry?.model?.[0];
  if (message?.role !== "assistant") throw new Error("Real persisted generation entry missing");
  const issued = message.content.find(c => c.type === "toolCall" && c.id === run.callId);
  expect(issued).toMatchObject({ type: "toolCall", arguments: { kind: "metadata", tag: "raw" } });
  const observed = f.lastPolicy();
  expect(observed.call.arguments).toEqual({ kind: "metadata", tag: transform ? "effective" : "raw" });
  expect(judge.owner).toBe(caller.id); expect(judge.conversationId).toBe(caller.conversation);
  const owned = f.factory.find(o => o.id === judge.id)!;
  expect(owned.models).not.toBe(caller.models);
  expect(() => f.current.privateAuthority.assertTask(caller.id, owned.models)).toThrow();
  expect((await f.current.runtime.engine.getTask(judge.id, bg))?.modelOperation).toEqual({ used: true });
  expect(task.modelOperation).toEqual({ used: false }); expect(f.used).not.toContain(caller.id);
  f.release.resolve(); const permission = await f.pendingPermission();
  // Harness generation retains its original 300s lifetime. Tool/auxiliary factory
  // budgets were shortened to 1s at first opening, NEVER after any scope was used.
  await new Promise(resolve => setTimeout(resolve, 1100));
  expect(caller.signal.aborted).toBe(false); expect(owned.signal.aborted).toBe(true);
  expect((await f.current.runtime.engine.getTask(caller.id, bg))?.modelOperation).toEqual({ used: false });
  await f.current.runtime.decide(f.row.id, permission, "allow"); await run.result; await f.conversation.waitForIdle(bg);
  expect(await text(f)).toContain("ORIGINAL_ROOT_RESULT");
  const result = (await transcript(f)).flatMap(e => e.model ?? []).find(m => m.role === "toolResult" && m.toolCallId === run.callId);
  expect(result).toMatchObject({ role: "toolResult", toolName: "threads", isError: false });
  expect(f.policyCalls.filter(p => p.call.id === run.callId).map(p => p.phase)).toEqual(["initial", "after-approval", "execution"]);
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
  expect(f.used).not.toContain(caller.id); expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
});

it("wrong native task, actual non-assistant entry, and wrong call ID cannot reuse a real generation's call", async () => {
  const f = await fixture({ modelIssued: true }); const run = await f.startModel(); const permission = await f.pendingPermission();
  const caller = f.actual(), task = await f.current.runtime.engine.getTask(caller.id, bg);
  if (!task?.owner || typeof task.input !== "object" || task.input === null || Array.isArray(task.input)) throw new Error("Real model task absent");
  const parent = task.owner, assistantId = task.input.assistant;
  const entries = await transcript(f), assistant = entries.find(e => e.id === assistantId), user = entries.find(e => e.model?.[0]?.role === "user");
  if (!assistant || !user) throw new Error("Actual generated transcript missing");
  for (const input of [
    { kind: "model" as const, assistant: assistant.id, callId: run.callId }, // wrong task/round membership, real tuple
    { kind: "model" as const, assistant: user.id, callId: run.callId }, // real wrong-kind entry, not fabricated
    { kind: "model" as const, assistant: assistant.id, callId: `${run.callId}-wrong` },
  ]) {
    const fake = await f.conversation.commit(tx => tx.createTask(ToolTask, input, { ownership: { kind: "task", taskId: parent } }), bg);
    const ended = await f.current.runtime.engine.waitForTask(fake, bg);
    expect(canonical(ended.state.outcome)).not.toContain("ORIGINAL_ROOT_RESULT");
    expect(f.count().classifications).toBe(1); expect(f.count().executed).toBe(0);
  }
  await f.current.runtime.decide(f.row.id, permission, "allow"); await run.result; await f.conversation.waitForIdle(bg);
  expect(f.count().executed).toBe(1); expect(f.count().classifications).toBe(1);
});

it.each(["phase", "call-id", "effective-payload", "forged-proof"] as const)("rejects %s against an actual active native permission invocation", async change => {
  const f = await fixture({ modelIssued: true, pauseJudge: true }); const run = await f.startModel(); await f.entered.promise;
  const caller = f.actual(), observed = f.lastPolicy();
  const call = change === "call-id" ? { ...observed.call, id: `${observed.call.id}-wrong` }
    : change === "effective-payload" ? { ...observed.call, arguments: { kind: "metadata", tag: "tampered" } } : observed.call;
  await expect(f.current.judges.admit(call, caller.conversation, caller.id, caller.models, f.row.id, bg,
    change === "phase" ? "execution" : "initial", change === "forged-proof" ? Object.freeze({}) : observed.invocation)).rejects.toThrow();
  f.release.resolve(); await run.result; await f.conversation.waitForIdle(bg);
  expect(await text(f)).not.toContain("ORIGINAL_ROOT_RESULT"); expect(f.count().classifications).toBe(1);
  expect(f.count().executed).toBe(0); expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
});

it.each(["omitted", "reordered"] as const)("explicit native Agent %s mandatory guard refuses execution, not just readiness metadata", async kind => {
  const f = await fixture({ modelIssued: true });
  const registry = f.current.runtime.pluginBindings().registry;
  const product = registry.snapshot().extension("promi.product-tools")!;
  const guard = registry.snapshot().extension("promi.permissions")!;
  await f.conversation.configure({ extensions: kind === "omitted" ? [product, f.current.judges.extension] : [guard, product, f.current.judges.extension] }, bg);
  const selected = await f.conversation.agent(bg);
  expect(selected.extensions.some(e => e.name === "promi.permissions")).toBe(kind === "reordered");
  expect(selected.extensions.at(-1)).not.toBe(guard);
  const run = await f.startModel(); await run.result; await f.conversation.waitForIdle(bg);
  expect(f.count()).toEqual({ classifications: 0, executed: 0, runningProvider: 0 });
  expect(await text(f)).not.toContain("ORIGINAL_ROOT_RESULT");
});

it.each(["selected-omit-restore", "registered-replace-restore"] as const)("%s cannot restore an original model-call judgment while awaiting classifier", async change => {
  const f = await fixture({ modelIssued: true, pauseJudge: true }); const run = await f.startModel(); await f.entered.promise;
  const registry = f.current.runtime.pluginBindings().registry, original = registry.snapshot().extension("promi.product-tools")!;
  if (change === "selected-omit-restore") {
    const before = (await f.conversation.agent(bg)).extensions;
    await f.conversation.configure({ extensions: before.filter(e => e.name !== "promi.permissions") }, bg);
    await f.conversation.configure({ extensions: before }, bg);
  } else {
    registry.install(defineExtension({ name: original.name, tools: [] })); registry.install(original);
  }
  f.release.resolve(); await run.result; await f.conversation.waitForIdle(bg);
  expect(await text(f)).not.toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count().classifications).toBe(1); expect(f.count().executed).toBe(0);
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
});

it("real model-issued caller final task writer rejects source revocation during serialization without reentrant native reads", async () => {
  const f = await fixture({ modelIssued: true, choice: "allow", writer: true });
  f.armWriter(f.policyABA);
  const run = await f.startModel(); await run.result; await f.conversation.waitForIdle(bg);
  expect(f.count().classifications).toBe(1); expect(f.count().executed).toBe(1);
  expect(await text(f)).not.toContain("ORIGINAL_ROOT_RESULT");
  expect(f.used).not.toContain(f.actual().id);
});
