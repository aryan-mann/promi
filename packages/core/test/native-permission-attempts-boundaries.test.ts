// FILE ONLY / UNRUN. Additive boundaries; historical refusal tests are not weakened.
import { expect, it } from "vitest";
import { PermissionAttempts, RetiredPermissions } from "@promi/runtime";
import { ProductChat } from "../src/core/system/product-tools/state.js";
import type { GenerationWaitProbe } from "./native-generation-toolwait.fixture.js";
import { acceptedModelToolMessages, answer, bg, bridgeFor, dialog, fixture, receipt, settled } from "./native-permission-attempts.fixture.js";

it("a previously committed allow cannot authorize a cold successor before execution intent", async () => {
  const f = await fixture({ recoveryV2: true, pauseApproval: true });
  const first = bridgeFor(f), run = await f.start(); void run.result.catch(() => undefined);
  const confirmation = await dialog(first.interactions), original = await receipt(f, await f.pendingPermission());
  answer(first.interactions, confirmation.id, true);
  await f.approvalEntered.promise; // Real after-approval await, native checkpoint still call.
  const allowed = await receipt(f, original.id), caller = f.actual();
  expect(allowed.status).toBe("allow");
  expect(f.count().executed).toBe(0);
  const task = await f.current.runtime.engine.getTask(caller.id, bg);
  expect(task?.modelOperation).toEqual({ used: false });
  expect(task?.state.status).toBe("running");
  if (task?.state.status === "running") expect(task.state.checkpoint).toMatchObject({ phase: "call" });
  first.close(); await f.reopenAll();
  const current = bridgeFor(f); f.current.runtime.resume();
  const fresh = await dialog(current.interactions), next = await receipt(f, await f.pendingPermission());
  expect(next.attempt?.original).toBe(original.id);
  expect(next.id).not.toBe(original.id);
  expect(f.count().executed).toBe(0);
  expect((await f.current.runtime.engine.snapshot(RetiredPermissions, caller.conversation, original.id, bg))?.receipt).toEqual(allowed);
  await expect(f.current.runtime.decide(f.row.id, original.id, "allow")).rejects.toThrow();
  answer(current.interactions, fresh.id, true);
  expect(JSON.stringify((await settled(f, run.id)).state.outcome)).toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
});

it("an interrupted consumed judge supplies no recovered answer and is never reopened or classified again", async () => {
  const f = await fixture({ recoveryV2: true, pauseJudge: true });
  const run = await f.start(); void run.result.catch(() => undefined); await f.entered.promise;
  const caller = f.actual(), judge = await f.judgeTask();
  expect((await f.current.runtime.engine.getTask(judge.id, bg))?.modelOperation).toEqual({ used: true });
  expect((await f.current.runtime.engine.getTask(caller.id, bg))?.modelOperation).toEqual({ used: false });
  const openings = f.factory.length;
  await f.reopenAll();
  expect(f.count().runningProvider).toBe(0); // close JOINED the actual provider cancellation
  const current = bridgeFor(f); f.current.runtime.resume();
  const confirmation = await dialog(current.interactions), next = await receipt(f, await f.pendingPermission());
  expect(next.attempt?.preview).toContain('"name":"threads"');
  expect(f.factory.slice(openings).some(o => o.id === judge.id)).toBe(false);
  expect(f.count().classifications).toBe(1);
  answer(current.interactions, confirmation.id, true);
  expect(JSON.stringify((await settled(f, run.id)).state.outcome)).toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
});

for (const transform of ["prepare", "hook"] as const) it(`refuses a ${transform}-transformed action rather than previewing host-derived effective inputs`, async () => {
  const generationWait: GenerationWaitProbe = { owners: [], events: [] };
  const f = await fixture({ recoveryV2: true, modelIssued: true, transform, generationWait });
  const first = bridgeFor(f), run = await f.startModel(); void run.result.catch(() => undefined);
  await dialog(first.interactions); const original = await receipt(f, await f.pendingPermission());
  const caller = f.actual();
  first.close(); await f.reopenAll();
  const current = bridgeFor(f); f.current.runtime.resume();
  const ended = await settled(f, caller.id);
  expect(ended.state.outcome.status).toBe("aborted");
  expect(f.policyDecisions.some(decision => decision.phase === "initial" && decision.kind === "deny" && decision.reason?.includes("Recovery refused"))).toBe(true);
  expect(current.interactions.snapshot()).toEqual([]);
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
  const audit = await f.current.runtime.engine.snapshot(PermissionAttempts, caller.conversation, original.id, bg);
  expect(audit?.supersession).toBeDefined();
  await expect(f.current.runtime.decide(f.row.id, original.id, "allow")).rejects.toThrow();
});

it("renders reversible ASCII-escaped canonical JSON so invisible Unicode cannot hide an action difference", async () => {
  const generationWait: GenerationWaitProbe = { owners: [], events: [] };
  const tag = "model-authored\u202e\u200b";
  const f = await fixture({ recoveryV2: true, modelIssued: true, generationWait, modelTag: tag });
  const first = bridgeFor(f), run = await f.startModel(); void run.result.catch(() => undefined);
  await dialog(first.interactions); await f.pendingPermission(); const caller = f.actual();
  first.close(); await f.reopenAll();
  const current = bridgeFor(f); f.current.runtime.resume();
  const confirmation = await dialog(current.interactions), next = await receipt(f, await f.pendingPermission());
  const preview = next.attempt?.preview;
  if (!preview) throw new Error("No exact preview");
  expect(preview).toContain("\\u202e\\u200b");
  expect(JSON.parse(preview)).toEqual({ name: "threads", arguments: { kind: "metadata", tag } });
  expect(confirmation.message).toContain(preview);
  expect(Buffer.byteLength(preview, "utf8")).toBeLessThanOrEqual(8192);
  answer(current.interactions, confirmation.id, false); await settled(f, caller.id);
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
});

it("refuses an oversized exact JSON preview non-destructively instead of truncating or hiding differences", async () => {
  const generationWait: GenerationWaitProbe = { owners: [], events: [] };
  const f = await fixture({ recoveryV2: true, modelIssued: true, generationWait, modelTag: "é".repeat(4096) });
  const first = bridgeFor(f), run = await f.startModel(); void run.result.catch(() => undefined);
  await dialog(first.interactions); const original = await receipt(f, await f.pendingPermission()), caller = f.actual();
  const before = await f.current.runtime.engine.getTask(caller.id, bg);
  first.close(); await f.reopenAll();
  const current = bridgeFor(f); f.current.runtime.resume();
  const ended = await settled(f, caller.id);
  expect(ended.state.outcome.status).toBe("completed");
  expect(JSON.stringify(await acceptedModelToolMessages(f, caller.id))).toContain("8192 UTF-8 bytes");
  expect(current.interactions.snapshot()).toEqual([]);
  expect(ended.input).toEqual(before?.input);
  expect((await receipt(f, original.id))).toEqual(original);
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
});

it("invalid current source is denied before a fresh human confirmation can repair it", async () => {
  const f = await fixture({ recoveryV2: true }), first = bridgeFor(f), run = await f.start(); void run.result.catch(() => undefined);
  await dialog(first.interactions); const original = await receipt(f, await f.pendingPermission());
  first.close(); await f.reopenAll();
  const conversation = await f.current.runtime.engine.conversation(f.conversation.id, bg);
  if (!conversation) throw new Error("Original conversation missing");
  await conversation.commit(async tx => { (await tx.doc(ProductChat, conversation.id)).rowIdentity = "invalid-current-source"; }, bg);
  const current = bridgeFor(f); f.current.runtime.resume(); await settled(f, run.id);
  expect(current.interactions.snapshot()).toEqual([]);
  await expect(f.current.runtime.decide(f.row.id, original.id, "allow")).rejects.toThrow();
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
});

it("a source/policy change after the successor answer still fences dispatch", async () => {
  const f = await fixture({ recoveryV2: true, pauseApproval: true });
  const first = bridgeFor(f), run = await f.start(); void run.result.catch(() => undefined);
  await dialog(first.interactions); await f.pendingPermission(); first.close(); await f.reopenAll();
  const current = bridgeFor(f); f.current.runtime.resume();
  const confirmation = await dialog(current.interactions), id = await f.pendingPermission();
  answer(current.interactions, confirmation.id, true); await f.approvalEntered.promise;
  expect((await receipt(f, id)).status).toBe("allow");
  const store = f.currentPolicies, state = store.snapshot();
  store.replace({ ...state, policies: state.policies.map(p => ({ ...p, rules: [{ id: "late-deny", tools: ["threads"], effect: "deny" as const, when: true }, ...p.rules] })) });
  f.approvalRelease.resolve(); await settled(f, run.id);
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
  await expect(f.current.runtime.decide(f.row.id, id, "allow")).rejects.toThrow();
});

it("opt-in on a later boot does NOT migrate a legacy null-completion claim or reopen its judgment", async () => {
  const options = { recoveryV2: false };
  const f = await fixture(options), first = bridgeFor(f), run = await f.start(); void run.result.catch(() => undefined);
  await dialog(first.interactions); const original = await receipt(f, await f.pendingPermission());
  expect(original.attempt).toBeUndefined();
  first.close(); options.recoveryV2 = true; await f.reopenAll();
  const current = bridgeFor(f); f.current.runtime.resume();
  const ended = await settled(f, run.id);
  expect(JSON.stringify(ended.state.outcome)).not.toContain("ORIGINAL_ROOT_RESULT");
  expect(current.interactions.snapshot()).toEqual([]);
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
});
