// UNRUN proposal. Kernel integration, not full application/HTTP/bootstrap acceptance.
import { expect, it } from "vitest";
import { defineExtension } from "@promi/runtime/native";
import { ProductChat } from "../src/core/system/product-tools/state.js";
import { bg, fixture } from "./native-permission-judge-owner.fixture.js";

it("marks only the genuine descendant judge used; long real human approval leaves caller Models unused", async () => {
  const f = await fixture({ pauseJudge: true });
  const run = await f.start(); await f.entered.promise;
  const caller = f.actual(), judge = await f.judgeTask();
  expect(judge.owner).toBe(caller.id); expect(judge.conversationId).toBe(caller.conversation);
  const models = f.factory.find(o => o.id === judge.id)!;
  expect(models).toBeDefined(); expect(models.models).not.toBe(caller.models);
  expect(() => f.current.privateAuthority.assertTask(caller.id, models.models)).toThrow();
  expect(() => f.current.privateAuthority.assertTask(judge.id, caller.models)).toThrow();
  expect(f.used).toEqual([judge.id]);
  expect((await f.current.runtime.engine.getTask(caller.id, bg))?.modelOperation).toEqual({ used: false });
  expect((await f.current.runtime.engine.getTask(judge.id, bg))?.modelOperation).toEqual({ used: true });
  f.release.resolve(); const id = await f.pendingPermission();
  // Genuine permission receipt, not a substituted confirm callback. Longer than the
  // actual 1000ms native inference budget; approval itself does not start that budget.
  await new Promise(resolve => setTimeout(resolve, 1100));
  expect(caller.signal.aborted).toBe(false); expect(models.signal.aborted).toBe(true);
  expect(f.current.judges.active).toEqual({ callers: 1, judges: 0 });
  await f.current.runtime.decide(f.row.id, id, "allow");
  expect(JSON.stringify((await run.result).state.outcome)).toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count()).toEqual({ classifications: 1, executed: 1, runningProvider: 0 });
  expect(f.used).toEqual([judge.id]);
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
});

it.each(["unattended", "hard-denied"] as const)("does no paid judgment for %s real policy ingress", async kind => {
  const f = await fixture({ unattended: kind === "unattended", deny: kind === "hard-denied" });
  const run = await f.start(); await run.result;
  expect(f.count()).toEqual({ classifications: 0, executed: 0, runningProvider: 0 });
  expect(f.used).toEqual([]);
});

it("rejects root/service Models and changed payload with real caller identity; cannot renew the old closure", async () => {
  const f = await fixture({ pauseJudge: true }); const run = await f.start(); await f.entered.promise;
  const actual = f.actual(), judges = f.current.judges;
  const call = { type: "toolCall" as const, id: "negative-only", name: "threads", arguments: { kind: "metadata" } };
  await expect(judges.admit(call, actual.conversation, actual.id, f.native.models, f.row.id, bg)).rejects.toThrow();
  await expect(judges.admit({ ...call, arguments: { kind: "changed" } }, actual.conversation, actual.id, actual.models, f.row.id, bg)).rejects.toThrow();
  f.release.resolve(); await run.result;
  await expect(judges.admit(call, actual.conversation, actual.id, actual.models, f.row.id, bg)).rejects.toThrow();
  expect(f.count().classifications).toBe(1); expect(f.count().executed).toBe(0);
  expect(judges.active).toEqual({ callers: 0, judges: 0 });
});

it("a real fake task with a copied nonce but wrong ownership never obtains judge inference", async () => {
  const f = await fixture({ pauseJudge: true }); const run = await f.start(); await f.entered.promise;
  const real = await f.judgeTask(); const task = await f.current.runtime.engine.getTask(real.id, bg);
  if (!task || typeof task.input !== "object" || task.input === null || Array.isArray(task.input) || typeof task.input.nonce !== "string") throw new Error("Actual nonce missing");
  const nonce = task.input.nonce;
  const fake = await f.conversation.commit(tx => tx.createTask(f.current.judges.task, { nonce }, { ownership: { kind: "conversation" } }), bg);
  expect((await f.current.runtime.engine.waitForTask(fake, bg)).state.outcome.status).not.toBe("completed");
  expect(f.used).toEqual([real.id]); expect(f.count().classifications).toBe(1);
  f.release.resolve(); const id = await f.pendingPermission(); await f.current.runtime.decide(f.row.id, id, "deny"); await run.result;
});

it.each(["source", "role", "trust", "policy", "registry"] as const)("%s ABA during the paid await permanently poisons original caller authority", async change => {
  const f = await fixture({ pauseJudge: true }); const run = await f.start(); await f.entered.promise;
  if (change === "source") {
    await f.conversation.commit(async tx => { (await tx.doc(ProductChat, f.conversation.id)).phase = "preparing"; }, bg);
    await f.conversation.commit(async tx => { (await tx.doc(ProductChat, f.conversation.id)).phase = "ready"; }, bg);
  } else if (change === "role") {
    f.store.patch(f.row.id, { temporary: true }); f.store.patch(f.row.id, { temporary: false });
  } else if (change === "trust") {
    const original = f.store.get(f.row.id)!.trustedDirectories;
    f.store.patch(f.row.id, { trustedDirectories: [{ path: f.root, access: "read-write" }] });
    f.store.patch(f.row.id, { trustedDirectories: original });
  } else if (change === "policy") f.policyABA();
  else {
    const registry = f.current.runtime.pluginBindings().registry;
    const original = registry.snapshot().extension("promi.product-tools")!;
    registry.install(defineExtension({ name: original.name, tools: [] })); registry.install(original);
  }
  f.release.resolve();
  expect(JSON.stringify((await run.result).state.outcome)).not.toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count().executed).toBe(0); expect(f.count().classifications).toBe(1);
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
});

it.each(["source", "role", "trust", "policy", "registry", "payload"] as const)("%s ABA after real approval and afterTool withholds caller final publication", async change => {
  const f = await fixture({ pauseAfter: true }); const run = await f.start();
  const id = await f.pendingPermission(); await f.current.runtime.decide(f.row.id, id, "allow"); await f.after.promise;
  expect(f.count().executed).toBe(1);
  if (change === "source") {
    await f.conversation.commit(async tx => { (await tx.doc(ProductChat, f.conversation.id)).phase = "preparing"; }, bg);
    await f.conversation.commit(async tx => { (await tx.doc(ProductChat, f.conversation.id)).phase = "ready"; }, bg);
  } else if (change === "role") { f.store.patch(f.row.id, { temporary: true }); f.store.patch(f.row.id, { temporary: false }); }
  else if (change === "trust") {
    const original = f.store.get(f.row.id)!.trustedDirectories;
    f.store.patch(f.row.id, { trustedDirectories: [{ path: f.root, access: "read-write" }] }); f.store.patch(f.row.id, { trustedDirectories: original });
  } else if (change === "payload") f.mutatePayload();
  else if (change === "policy") f.policyABA();
  else {
    const registry = f.current.runtime.pluginBindings().registry, original = registry.snapshot().extension("promi.product-tools")!;
    registry.install(defineExtension({ name: original.name, tools: [] })); registry.install(original);
  }
  f.finish.resolve();
  expect(JSON.stringify((await run.result).state.outcome)).not.toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count().classifications).toBe(1);
});

it.each(["role", "trust", "policy", "registry", "payload"] as const)("synchronous source guard rejects %s in actual task batch preparation, without Harness reentry", async change => {
  const f = await fixture({ choice: "allow", writer: true });
  f.armWriter(() => {
    if (change === "role") { f.store.patch(f.row.id, { temporary: true }); f.store.patch(f.row.id, { temporary: false }); }
    else if (change === "trust") {
      const original = f.store.get(f.row.id)!.trustedDirectories;
      f.store.patch(f.row.id, { trustedDirectories: [{ path: f.root, access: "read-write" }] }); f.store.patch(f.row.id, { trustedDirectories: original });
    } else if (change === "payload") f.mutatePayload();
    else if (change === "policy") f.policyABA();
    else {
      const registry = f.current.runtime.pluginBindings().registry, original = registry.snapshot().extension("promi.product-tools")!;
      registry.install(defineExtension({ name: original.name, tools: [] })); registry.install(original);
    }
  });
  const run = await f.start();
  expect(JSON.stringify((await run.result).state.outcome)).not.toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count().executed).toBe(1); expect(f.count().classifications).toBe(1);
});

it("aborting the actual parent joins judge task and provider cancellation before releasing private closure", async () => {
  const f = await fixture({ pauseJudge: true }); const run = await f.start(); await f.entered.promise;
  const child = await f.judgeTask();
  await f.current.runtime.engine.abortTask(run.id, bg); await run.result;
  expect((await f.current.runtime.engine.getTask(child.id, bg))?.state.status).toBe("terminal");
  expect(f.count()).toEqual({ classifications: 1, executed: 0, runningProvider: 0 });
  expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
});

it("SQLite reopen cannot reconstruct an unused caller's already-claimed private judge closure", async () => {
  const f = await fixture(); const run = await f.start(); const permission = await f.pendingPermission();
  // Close is genuine native interruption, not a simulated process crash. The persisted
  // claim is stronger: even unused caller Models cannot acquire another judge closure.
  void run.result.catch(() => undefined);
  const before = f.count().classifications; const boot = await f.reopen(); boot.runtime.resume();
  const ended = await boot.runtime.engine.waitForTask(run.id, bg);
  expect(JSON.stringify(ended.state.outcome)).not.toContain("ORIGINAL_ROOT_RESULT");
  expect(f.count().classifications).toBe(before); expect(f.count().executed).toBe(0);
  // A stale receipt is DATA, never cold authority to restart paid inference.
  await boot.runtime.decide(f.row.id, permission, "allow").catch(() => undefined);
  expect(f.count().classifications).toBe(before);
});

it("retires >1000 sequential real judgments; cold IDs/receipts never retain active private closures", { tags: ["stress"], timeout: 180000 }, async () => {
  const f = await fixture(); let first: ReturnType<typeof f.actual> | undefined, firstPermission: string | undefined;
  for (let i = 0; i < 1007; i++) {
    const run = await f.start(); const permission = await f.pendingPermission();
    firstPermission ??= permission;
    await f.current.runtime.decide(f.row.id, permission, "allow");
    expect(JSON.stringify((await run.result).state.outcome)).toContain("ORIGINAL_ROOT_RESULT");
    first ??= f.actual();
    expect(f.current.judges.active).toEqual({ callers: 0, judges: 0 });
  }
  expect(f.count()).toEqual({ classifications: 1007, executed: 1007, runningProvider: 0 });
  expect(() => f.current.privateAuthority.assertTask(first!.id, first!.models)).toThrow();
  await expect(f.current.judges.admit({ type: "toolCall", id: "cold", name: "threads", arguments: { kind: "metadata" } }, first!.conversation, first!.id, first!.models, f.row.id, bg)).rejects.toThrow();
  await f.current.runtime.decide(f.row.id, firstPermission!, "allow");
  await expect(f.current.runtime.decide(f.row.id, firstPermission!, "deny")).rejects.toThrow();
  expect((await f.current.runtime.pendingPermissions(f.row.id)).length).toBeLessThanOrEqual(1);
  expect(f.count().classifications).toBe(1007);
});
