// FILE ONLY / UNRUN. No paid provider, live profile, HTTP or product-authentication claim.
import { expect, it } from "vitest";
import { canonical, PermissionAttempts, PermissionCurrent, RetiredPermissions } from "@promi/runtime";
import type { GenerationWaitProbe } from "./native-generation-toolwait.fixture.js";
import { answer, bg, bridgeFor, dialog, fixture, receipt, settled } from "./native-permission-attempts.fixture.js";

for (const modelIssued of [false, true]) for (const allow of [false, true]) {
  it(`v2 ${modelIssued ? "model-issued" : "nested"} pending ${allow ? "approve" : "deny"} reopens the SAME unused action`, async () => {
    const generationWait: GenerationWaitProbe = { owners: [], events: [] };
    const f = await fixture({ recoveryV2: true, modelIssued, ...(modelIssued ? { generationWait } : {}) });
    const first = bridgeFor(f);
    const run = modelIssued ? await f.startModel() : await f.start();
    void run.result.catch(() => undefined);
    const oldDialog = await dialog(first.interactions);
    const original = await receipt(f, await f.pendingPermission());
    const caller = f.actual();
    const tool = await f.current.runtime.engine.getTask(caller.id, bg);
    expect(tool?.modelOperation).toEqual({ used: false });
    expect(original.attempt?.semantics).toBe(2);
    const binding = await f.current.runtime.engine.snapshot(PermissionAttempts, caller.conversation, original.id, bg);
    const judge = await f.current.runtime.engine.getTask((await f.judgeTask()).id, bg);
    if (!judge) throw new Error("Original native judge record missing");
    expect(judge.modelOperation).toEqual({ used: true });
    expect(judge.state.status).toBe("terminal");
    if (judge.state.status === "terminal") expect(judge.state.outcome).toEqual({ status: "completed", result: null });
    const oldFactory = f.factory.length;
    first.close();
    expect(() => answer(first.interactions, oldDialog.id, true)).toThrow(/no longer waiting/);
    await f.reopenAll(); // Native SQLite + every product store + NativeModels/private/root owners.
    expect(() => f.current.privateAuthority.assertTask(caller.id, caller.models)).toThrow();
    expect(f.current.runtime.permissionActionable(original)).toBe(false);
    await expect(f.current.runtime.decide(f.row.id, original.id, "allow")).rejects.toThrow(/superseded|revalidation/);
    const current = bridgeFor(f); // Construct BEFORE resume: old pending must stay invisible.
    await current.bridge.flush();
    expect(current.interactions.snapshot()).toEqual([]);
    f.current.runtime.resume();
    const successorDialog = await Promise.race([
      dialog(current.interactions, i => i.title === "Revalidate the original action?"),
      settled(f, caller.id).then(record => { throw new Error(`Original caller ended before revalidation dialog: ${JSON.stringify(record.state)}`); }),
    ]);
    const successor = await receipt(f, await f.pendingPermission());
    expect(successor.id).not.toBe(original.id);
    expect(successor.taskId).toBe(caller.id);
    expect(successor.attempt?.sequence).toBeGreaterThan(original.attempt!.sequence);
    expect(successor.attempt?.generation).not.toBe(original.attempt?.generation);
    expect(successor.attempt?.original).toBe(original.id);
    const exact = canonical({ name: "threads", arguments: modelIssued ? { kind: "metadata", tag: "raw" } : { kind: "metadata" } });
    expect(successor.attempt?.preview).toBe(exact);
    expect(successorDialog.message).toContain(original.id);
    expect(successorDialog.message).toContain(exact);
    expect(Buffer.byteLength(exact, "utf8")).toBeLessThanOrEqual(8192);
    const oldRecord = await f.current.runtime.engine.snapshot(PermissionAttempts, caller.conversation, original.id, bg);
    expect(oldRecord?.binding).toEqual(binding?.binding);
    expect(oldRecord?.supersession).toEqual({ sequence: successor.attempt?.sequence });
    expect((await f.current.runtime.engine.snapshot(RetiredPermissions, caller.conversation, original.id, bg))?.receipt).toEqual(original);
    await expect(f.current.runtime.decide(f.row.id, original.id, "allow")).rejects.toThrow();
    expect(f.count().classifications).toBe(1);
    expect(f.factory.slice(oldFactory).some(o => o.id === judge.id)).toBe(false);
    expect(f.actual().models).not.toBe(caller.models);
    const reopenedTool = await f.current.runtime.engine.getTask(caller.id, bg);
    expect(reopenedTool?.input).toEqual(tool?.input); // same native raw assistant/index provenance
    expect(reopenedTool?.owner).toBe(tool?.owner);
    expect(reopenedTool?.modelOperation).toEqual({ used: false });
    answer(current.interactions, successorDialog.id, allow);
    const ended = await settled(f, caller.id);
    if (allow) expect(ended.state.outcome.status).toBe("completed");
    if (!tool?.owner) throw new Error("Actual native parent missing");
    const parent = await settled(f, tool.owner);
    let acceptedOutput: string;
    if (modelIssued) {
      const conversation = await f.current.runtime.engine.conversation(caller.conversation, bg);
      if (!conversation) throw new Error("Actual native conversation missing");
      const entries = await conversation.entries({ order: "ascending" }, 100, undefined, bg);
      const callId = f.lastPolicy().call.id;
      acceptedOutput = JSON.stringify(entries.items.flatMap(entry => entry.model ?? []).filter(message => message.role === "toolResult" && message.toolCallId === callId));
    } else acceptedOutput = JSON.stringify(parent.state.outcome);
    // ToolTask's terminal DATA is only {kind:"nested"|"model"}; accepted payload
    // belongs to the real parent NestedCallDoc outcome or actual tool-result entry.
    expect(acceptedOutput.includes("ORIGINAL_ROOT_RESULT")).toBe(allow);
    expect((await receipt(f, successor.id)).status).toBe(allow ? "allow" : "deny");
    expect(f.count()).toEqual({ classifications: 1, executed: allow ? 1 : 0, runningProvider: 0 });
    expect(f.used).not.toContain(caller.id);
    expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
    expect(f.current.runtime.activePermissionAttempts).toBe(0);
    if (modelIssued) expect(generationWait.owners.filter(o => o.purpose === "generation").every(o => o.lifetimeMs === 1000)).toBe(true);
  }, 20000);
}

it("reevaluates a current hard deny with the same policy store before any successor dialog or renewed inference", async () => {
  const f = await fixture({ recoveryV2: true });
  const first = bridgeFor(f), run = await f.start(); void run.result.catch(() => undefined);
  await dialog(first.interactions); const old = await receipt(f, await f.pendingPermission());
  first.close(); await f.reopenAll();
  const store = f.currentPolicies, state = store.snapshot();
  store.replace({ ...state, policies: state.policies.map(p => ({ ...p, rules: [{ id: "cold-hard-deny", tools: ["threads"], effect: "deny" as const, when: true }, ...p.rules] })) });
  const current = bridgeFor(f); f.current.runtime.resume();
  const ended = await settled(f, run.id);
  expect(JSON.stringify(ended.state.outcome)).not.toContain("ORIGINAL_ROOT_RESULT");
  expect(current.interactions.snapshot()).toEqual([]);
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
  await expect(f.current.runtime.decide(f.row.id, old.id, "allow")).rejects.toThrow();
});

it("reevaluates changed policy without a judge; a newly permissive policy still requires fresh exact confirmation", async () => {
  const f = await fixture({ recoveryV2: true });
  const first = bridgeFor(f), run = await f.start(); void run.result.catch(() => undefined);
  await dialog(first.interactions); const old = await receipt(f, await f.pendingPermission());
  first.close(); await f.reopenAll();
  const store = f.currentPolicies, state = store.snapshot();
  store.replace({ ...state, policies: state.policies.map(p => ({ ...p, rules: [] })) });
  const current = bridgeFor(f); f.current.runtime.resume();
  const confirmation = await dialog(current.interactions);
  const next = await receipt(f, await f.pendingPermission());
  expect(next.revision).not.toBe(old.revision);
  expect(next.attempt?.preview).toBe(canonical({ name: "threads", arguments: { kind: "metadata" } }));
  expect(f.count().executed).toBe(0);
  answer(current.interactions, confirmation.id, true);
  expect(JSON.stringify((await settled(f, run.id)).state.outcome)).toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
});

for (const useCaller of [false, true]) it(`never recovers ${useCaller ? "used owner" : "unsafe execution intent"} or dispatches uncertain effects again`, async () => {
  const f = await fixture({ recoveryV2: true, choice: "allow", pauseAfter: true, useCaller, unsafe: !useCaller });
  const run = await f.start(); void run.result.catch(() => undefined); await f.after.promise;
  const caller = f.actual(), original = await f.current.runtime.engine.getTask(caller.id, bg);
  expect(f.count().executed).toBe(1);
  expect(original?.modelOperation).toEqual({ used: useCaller });
  await f.reopenAll();
  const current = bridgeFor(f); f.current.runtime.resume(); f.finish.resolve();
  await settled(f, run.id);
  expect(f.count().executed).toBe(1);
  expect(f.count().classifications).toBe(useCaller ? 2 : 1);
  expect(current.interactions.snapshot()).toEqual([]);
  const ended = await f.current.runtime.engine.getTask(caller.id, bg);
  expect(ended?.input).toEqual(original?.input);
  expect(ended?.modelOperation).toEqual(original?.modelOperation);
  expect(JSON.stringify(ended?.state)).not.toContain("ORIGINAL_ROOT_RESULT");
});

for (const stop of [false, true]) it(`a successor ${stop ? "Stop" : "expiry"} cannot execute or leave an answerable dialog`, async () => {
  const f = await fixture({ recoveryV2: true, permissionTtlMs: stop ? 300000 : 300 });
  const first = bridgeFor(f), run = await f.start(); void run.result.catch(() => undefined);
  await dialog(first.interactions); await f.pendingPermission(); first.close(); await f.reopenAll();
  const current = bridgeFor(f); f.current.runtime.resume();
  const confirmation = await dialog(current.interactions), id = await f.pendingPermission();
  if (stop) await f.current.runtime.engine.abortTask(run.id, bg);
  await settled(f, run.id);
  expect((await receipt(f, id)).status).toBe(stop ? "cancelled" : "expired");
  // Broker retraction is driven by the actual native publication observer.
  if (current.interactions.snapshot().length) await new Promise<void>(resolve => {
    const detach = current.interactions.subscribe(() => { if (!current.interactions.snapshot().length) { detach(); resolve(); } });
    if (!current.interactions.snapshot().length) { detach(); resolve(); }
  });
  expect(() => answer(current.interactions, confirmation.id, true)).toThrow(/no longer waiting/);
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
  expect(f.current.runtime.activePermissionAttempts).toBe(0);
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
});

it("uses monotone task-bound attempts across repeated genuine cold interruptions, never an old answer or expiry", async () => {
  const f = await fixture({ recoveryV2: true });
  const run = await f.start(); void run.result.catch(() => undefined);
  let old = await receipt(f, await f.pendingPermission());
  const original = old.id;
  for (let i = 0; i < 4; i++) {
    await f.reopenAll(); const current = bridgeFor(f); f.current.runtime.resume();
    const confirmation = await dialog(current.interactions), next = await receipt(f, await f.pendingPermission());
    expect(next.taskId).toBe(old.taskId);
    expect(next.attempt?.sequence).toBeGreaterThan(old.attempt!.sequence);
    expect(next.attempt?.original).toBe(original);
    const pointer = await f.current.runtime.engine.snapshot(PermissionCurrent, next.taskId, bg);
    expect(pointer?.current).toBe(next.id);
    await expect(f.current.runtime.decide(f.row.id, old.id, "allow")).rejects.toThrow();
    expect(f.current.runtime.activePermissionAttempts).toBe(1);
    if (i === 3) { answer(current.interactions, confirmation.id, true); await settled(f, run.id); }
    current.close(); old = next;
  }
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
  expect(f.current.runtime.activePermissionAttempts).toBe(0);
});

it("archives a terminal v2 receipt before the next real cold approval without reopening retired task scope", async () => {
  const f = await fixture({ recoveryV2: true });
  let firstAllowed: Awaited<ReturnType<typeof receipt>> | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    const first = bridgeFor(f), run = await f.start(); void run.result.catch(() => undefined);
    await Promise.race([dialog(first.interactions), run.result.then(record => { throw new Error(`Caller ended before its real dialog: ${JSON.stringify(record.state)}`); })]);
    await f.pendingPermission(); first.close(); await f.reopenAll();
    const current = bridgeFor(f); f.current.runtime.resume();
    const confirmation = await dialog(current.interactions), id = await f.pendingPermission();
    answer(current.interactions, confirmation.id, true);
    expect(JSON.stringify((await settled(f, run.id)).state.outcome)).toContain("ORIGINAL_ROOT_RESULT");
    const allowed = await receipt(f, id); firstAllowed ??= allowed;
    expect(allowed.status).toBe("allow"); current.close();
    expect(f.current.runtime.activePermissionAttempts).toBe(0);
  }
  if (!firstAllowed) throw new Error("Actual first decision DATA missing");
  expect((await f.current.runtime.engine.snapshot(RetiredPermissions, f.conversation.id, firstAllowed.id, bg))?.receipt).toEqual(firstAllowed);
  await expect(f.current.runtime.decide(f.row.id, firstAllowed.id, "allow")).rejects.toThrow();
  expect(f.count()).toEqual({ classifications: 2, executed: 2, runningProvider: 0 });
}, 20000);

it("retains only active callers/receipts over 1,007 actual v2 approval lifetimes with cold successors", { tags: ["stress"], timeout: 600000 }, async () => {
  const f = await fixture({ recoveryV2: true });
  let retired: string | undefined;
  for (let i = 0; i < 1007; i++) {
    const first = bridgeFor(f), run = await f.start(); void run.result.catch(() => undefined);
    await dialog(first.interactions); const initial = await receipt(f, await f.pendingPermission());
    first.close(); await f.reopenAll();
    const current = bridgeFor(f); f.current.runtime.resume();
    const confirmation = await dialog(current.interactions), next = await receipt(f, await f.pendingPermission());
    expect(f.current.runtime.activePermissionAttempts).toBe(1);
    expect((await f.current.runtime.pendingPermissions(f.row.id)).length).toBeLessThanOrEqual(2);
    answer(current.interactions, confirmation.id, true); await settled(f, run.id); current.close();
    expect(f.current.runtime.activePermissionAttempts).toBe(0);
    expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
    retired ??= initial.id;
    await expect(f.current.runtime.decide(f.row.id, retired, "allow")).rejects.toThrow();
    expect((await receipt(f, next.id)).status).toBe("allow");
  }
  expect(f.count()).toEqual({ classifications: 1007, executed: 1007, runningProvider: 0 });
});
