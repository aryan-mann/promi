// ALL UNRUN. Actual native SDK + NativePrivateAuthority/Models + SQLite.
// Supplemental kernel fault/recovery tests; product permission semantics are tested
// separately in native-generation-toolwait.test.ts. No synthetic permission grants.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { context, type StorageWrite } from "@promi/runtime/native";
import { admissionFixture, bg, gate } from "./native-generation-admission.fixture.js";

const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const hasAssistant = (batches: readonly (readonly StorageWrite[])[]) => batches.some(batch => batch.some(w => w.type === "entry" && w.value.kind === "pi.assistant" && w.value.model?.some(m => m.role === "assistant" && m.stopReason !== "aborted")));
async function entries(f: Awaited<ReturnType<typeof admissionFixture>>) {
  return (await f.current.conversation.entries({ order: "ascending" }, 100, undefined, bg)).items;
}
function sizes(f: Awaited<ReturnType<typeof admissionFixture>>) {
  return Reflect.get(Reflect.get(f.current.harness, "modelOperations"), "sizes");
}

it("successful assistant admission retires actual I/O BEFORE storage starts, even when storage takes >1250ms", async () => {
  const f = await admissionFixture({ tools: true });
  const admitted = gate(), release = gate();
  f.beforeStore(async batches => {
    if (!hasAssistant(batches)) return;
    f.beforeStore(undefined);
    const original = f.owners.find(o => o.input.purpose === "generation")!;
    expect(original.input.lifetimeMs).toBe(1000);
    expect(original.owner.signal.aborted).toBe(true);
    expect(original.events.slice(-3)).toEqual(["current", "dispose", "disposed"]);
    admitted.resolve(); await release.promise;
  });
  try {
    const run = await f.start();
    await admitted.promise; await delay(1300);
    expect(f.owners.filter(o => o.input.purpose === "generation")).toHaveLength(1);
    release.resolve(); await f.toolEntered.promise;
    const parent = await f.generation();
    expect(parent.state.status).toBe("waiting");
    expect(parent.modelOperation?.accepted?.kind).toBe("tools");
    f.toolRelease.resolve(); expect((await run.result).status).toBe("done");
    await f.current.conversation.waitForIdle(bg);
    expect(f.owners.filter(o => o.input.purpose === "generation")).toHaveLength(2);
    expect(sizes(f)).toEqual({ slots: 0, accepted: 0, denied: 0, pending: 0, recovered: 0 });
  } finally { release.resolve(); }
}, 15000);

it("failed assistant assembly cannot mint accepted DATA", async () => {
  const f = await admissionFixture({ hooks: { afterResponse(message) {
    // Real afterResponse mutation fails actual recordUsage assembly, not a fake commit.
    Object.defineProperty(message.usage, "input", { get() { throw new Error("assistant assembly rejected"); }, configurable: true });
  } } });
  const run = await f.start(); await run.result;
  await f.current.conversation.waitForIdle(bg);
  const generation = await f.generation();
  expect(generation.modelOperation).toEqual({ used: true });
  expect((await entries(f)).some(e => e.model?.some(m => m.role === "assistant" && m.stopReason === "stop"))).toBe(false);
  expect(f.owners.every(o => o.owner.signal.aborted)).toBe(true);
}, 15000);

it.each(["throw", "revoke"] as const)("FINAL public writer guard %s AFTER native candidate guards cannot accept revoked data", async mode => {
  // Transparent fault injection into the ACTUAL internal Session method. Not an
  // execution-API substitute, not a callback claiming acceptance. Deep native
  // implementation is resolved from the same @promi/runtime dependency cohort.
  const runtimeRequire = createRequire(import.meta.resolve("@promi/runtime/native"));
  const packageFile = runtimeRequire.resolve("@earendil-works/pi-durable/package.json");
  const { SessionImpl } = await import(pathToFileURL(join(dirname(packageFile), "dist/session/session.js")).href);
  let armed = false, threw = false;
  const f = await admissionFixture({ hooks: { afterResponse() { armed = true; } } });
  const original = SessionImpl.prototype.commitWith;
  const spy = vi.spyOn(SessionImpl.prototype, "commitWith").mockImplementation(function(this: object, ...args: unknown[]) {
    const [change, ctx, scope, options] = args;
    if (this !== f.current.harness || !armed || typeof scope !== "object" || scope === null || !Reflect.get(scope, "taskId")) return Reflect.apply(original, this, args);
    const previous = options && typeof options === "object" ? Reflect.get(options, "beforeCommit") : undefined;
    return Reflect.apply(original, this, [change, ctx, scope, { ...(typeof options === "object" && options !== null ? options : {}), beforeCommit() {
      if (previous) Reflect.apply(previous, undefined, []);
      armed = false; threw = true;
      expect(f.originalOwner().owner.signal.aborted).toBe(false);
      expect(f.originalOwner().events.at(-1)).toBe("current");
      if (mode === "revoke") { f.native.setProvider(f.faux.provider); return; }
      throw new Error("post native guards final writer refusal");
    } }]);
  });
  try {
    const run = await f.start(); await run.result; await f.current.conversation.waitForIdle(bg);
    expect(threw).toBe(true);
    expect((await f.generation()).modelOperation).toEqual({ used: true });
    expect((await entries(f)).some(e => e.kind === "pi.assistant" && e.model?.some(m => m.role === "assistant" && m.stopReason === "stop"))).toBe(false);
  } finally { spy.mockRestore(); }
}, 15000);

it("original source revocation during afterResponse refuses the unaccepted assistant", async () => {
  let revoke: (() => void) | undefined;
  const f = await admissionFixture({ hooks: { afterResponse() { revoke?.(); } } });
  // Actual NativeModels registration incarnation ABA, no synthetic source guard.
  revoke = () => { f.native.setProvider(f.faux.provider); };
  const run = await f.start(); await run.result; await f.current.conversation.waitForIdle(bg);
  expect((await f.generation()).modelOperation).toEqual({ used: true });
  expect(f.originalOwner().owner.signal.aborted).toBe(true);
  expect((await entries(f)).some(e => e.model?.some(m => m.role === "assistant" && m.stopReason === "stop"))).toBe(false);
}, 15000);

it("preacceptance afterResponse timeout uses the SAME original 1000ms operation, never DATA success or renewal", async () => {
  const entered = gate(), release = gate();
  const f = await admissionFixture({ hooks: { async afterResponse(_message, _api, ctx) {
    entered.resolve(); await context.awaitWithContext(release.promise, ctx);
  } } });
  try {
    const run = await f.start(); await entered.promise; await delay(1300);
    await run.result; await f.current.conversation.waitForIdle(bg);
    expect((await f.generation()).modelOperation).toEqual({ used: true });
    expect(f.owners.filter(o => o.input.purpose === "generation")).toHaveLength(1);
    expect(f.originalOwner().owner.signal.aborted).toBe(true);
    expect(f.originalOwner().events.filter(e => e === "dispose")).toHaveLength(1);
  } finally { release.resolve(); }
}, 15000);

it("storage failure AFTER logical assistant admission leaves I/O dead and publishes no false success; cold used request refuses", async () => {
  const f = await admissionFixture();
  let saw = false;
  f.beforeStore(batches => {
    if (!hasAssistant(batches)) return;
    saw = true; f.beforeStore(undefined);
    expect(f.originalOwner().owner.signal.aborted).toBe(true);
    throw new Error("synthetic storage failure before SQLite durability");
  });
  const run = await f.start();
  await expect(run.result).rejects.toThrow();
  await f.current.harness.closed;
  expect(saw).toBe(true);
  const original = f.originalOwner().input.taskId;
  expect(f.originalOwner().owner.signal.aborted).toBe(true);
  await f.reopen(); f.current.harness.resume(); await f.current.conversation.waitForIdle(bg);
  expect(f.owners.filter(o => o.input.taskId === original)).toHaveLength(1);
  const ended = await f.current.harness.getTask(original, bg);
  expect(ended?.modelOperation).toEqual({ used: true });
  expect(ended?.state.status).toBe("terminal");
  expect((await entries(f)).some(e => e.model?.some(m => m.role === "assistant" && m.stopReason === "stop"))).toBe(false);
}, 15000);

it("close/reopen USED without acceptance refuses, even though original provider response was consumed", async () => {
  const entered = gate(), release = gate();
  const f = await admissionFixture({ hooks: { async afterResponse(_message, _api, ctx) { entered.resolve(); await context.awaitWithContext(release.promise, ctx); } } });
  const run = await f.start(); void run.result.catch(() => {}); await entered.promise;
  const original = await f.generation();
  expect(original.modelOperation).toEqual({ used: true });
  await f.current.close(); release.resolve();
  await f.reopen(); f.current.harness.resume(); await f.current.conversation.waitForIdle(bg);
  expect(f.owners.filter(o => o.input.taskId === original.id)).toHaveLength(1);
  const ended = await f.current.harness.getTask(original.id, bg);
  expect(ended?.state.status).toBe("terminal");
  expect(ended?.modelOperation).toEqual({ used: true });
}, 15000);

it.each([false, true])("close/reopen genuine accepted DATA tools resumes with NO generation Models (legacy receipt absent=%s)", async legacy => {
  const f = await admissionFixture({ tools: true });
  const run = await f.start(); void run.result.catch(() => {}); await f.toolEntered.promise;
  const original = await f.generation();
  expect(original.modelOperation?.accepted?.assistant).toBeDefined();
  await f.current.close();
  if (legacy) await f.rewriteClosedTask(original.id, record => ({ ...record, modelOperation: { used: true } }));
  await f.reopen(); f.current.harness.resume();
  // The replay-safe harmless ToolTask may reopen unused authority; the accepted
  // USED generation must never do so. This does not solve v20 caller recovery.
  f.toolRelease.resolve(); await f.current.conversation.waitForIdle(bg);
  expect(f.owners.filter(o => o.input.taskId === original.id)).toHaveLength(1);
  const ended = await f.current.harness.getTask(original.id, bg);
  expect(ended?.state.status).toBe("terminal");
  if (ended?.state.status === "terminal") expect(ended.state.outcome.status).toBe("completed");
  expect((await entries(f)).some(e => JSON.stringify(e.model).includes("NATIVE_FRESH_ANSWER"))).toBe(true);
  expect(f.owners.filter(o => o.input.purpose === "generation")).toHaveLength(2);
}, 15000);

it.each(["entry", "task", "call", "membership", "waiting"] as const)("wrong %s in persisted receipt refuses DATA recovery, never opens a replacement used owner", async wrong => {
  const f = await admissionFixture({ tools: true });
  const run = await f.start(); void run.result.catch(() => {}); await f.toolEntered.promise;
  const original = await f.generation();
  const user = (await entries(f)).find(e => e.kind === "pi.user");
  if (!user) throw new Error("Actual native user entry absent");
  await f.rewriteClosedTask(original.id, record => {
    const receipt = record.modelOperation?.accepted;
    if (!receipt) throw new Error("Actual acceptance receipt absent");
    if (wrong === "waiting") {
      if (record.state.status !== "waiting") throw new Error("Actual native wait absent");
      return { ...record, state: { ...record.state, on: [record.id] } };
    }
    const child = f.owners.find(o => o.input.purpose === "tool");
    if (!child) throw new Error("Actual native ToolTask owner absent");
    const accepted = wrong === "entry" ? { ...receipt, assistant: user.id }
      : wrong === "task" ? { ...receipt, taskId: child.input.taskId }
      : wrong === "call" ? { ...receipt, calls: [{ ...receipt.calls[0]!, id: "not-the-native-call" }] }
      : { ...receipt, tools: [record.id] };
    return { ...record, modelOperation: { used: true, accepted } };
  });
  await f.reopen(); f.current.harness.resume(); await f.current.conversation.waitForIdle(bg);
  expect(f.owners.filter(o => o.input.taskId === original.id)).toHaveLength(1);
  const ended = await f.current.harness.getTask(original.id, bg);
  expect(ended?.state.status).toBe("terminal");
  if (ended?.state.status === "terminal") expect(ended.state.outcome.status).not.toBe("completed");
}, 15000);

it("sequential/unoffered accepted call membership survives DATA recovery and creates no same-task inference", async () => {
  const f = await admissionFixture({ tools: true, sequential: true, unoffered: true });
  const run = await f.start(); void run.result.catch(() => {}); await f.toolEntered.promise;
  const original = await f.generation();
  expect(original.modelOperation?.accepted?.calls).toEqual([
    { id: "native-first", unoffered: false }, { id: "native-unoffered", unoffered: true }, { id: "native-last", unoffered: false },
  ]);
  await f.current.close(); await f.reopen(); f.current.harness.resume(); f.toolRelease.resolve();
  await f.current.conversation.waitForIdle(bg);
  expect(f.owners.filter(o => o.input.taskId === original.id)).toHaveLength(1);
  const results = (await entries(f)).flatMap(e => e.model ?? []).filter(m => m.role === "toolResult");
  expect(results.map(m => m.toolCallId)).toEqual(["native-first", "native-unoffered", "native-last"]);
  expect(results.find(m => m.toolCallId === "native-unoffered")?.isError).toBe(true);
  expect(sizes(f)).toEqual({ slots: 0, accepted: 0, denied: 0, pending: 0, recovered: 0 });
}, 15000);
