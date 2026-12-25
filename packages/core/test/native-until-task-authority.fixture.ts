// UNRUN. Genuine native/Core fixture; control hooks only pause/forward actual
// calls and handles. No replacement Models/owner/lease/ancestry/policy. No network.
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime, ConversationDirectory, createSchedules, createUntilCodemode, type HostCheckScope } from "@promi/runtime";
import { context, AgentDoc, configure, defineDoc, defineExtension, defineTool, hook, ToolTask, resolveUntilOwner,
  type HookApi, type SetTimer, type TaskId, type ConversationId } from "@promi/runtime/native";
import { NodeExecutionEnv, openNodeSqliteStorage } from "@promi/runtime/node";
import { expect, vi } from "vitest";
import { SessionStore } from "../src/core/chats/session-store.js";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";
import { nativeScheduleProduct } from "../src/core/scheduling/schedule-view.js";
import { ProductChat, ready, rowIdentity, forkProduct, hash } from "../src/core/system/product-tools/state.js";
import { NativeUntilTaskAuthority, type NativeUntilCheckHandle } from "../src/core/scheduling/until-task-authority.js";
import { durableSecurity } from "../src/core/security/durable-security.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";
import { privateSourceFixture } from "./native-until-private-source.fixture.js";
export const bg = context.BACKGROUND_CONTEXT;
export const code = "await tools.audited_read({}); return false;";
export function gate() {
  let resolve!: () => void, done = false;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve() { done = true; resolve(); }, get done() { return done; } };
}
class Clock {
  time = 1700000000000; now = () => this.time;
  timers = new Set<{ at: number; call(): void }>();
  setTimer: SetTimer = (call, delay) => { const t = { at: this.time + delay, call }; this.timers.add(t); return () => { this.timers.delete(t); }; };
  advance(ms: number) { this.time += ms; for (const t of [...this.timers]) if (t.at <= this.time) { this.timers.delete(t); t.call(); } }
}
export async function fixture(inference = false, ruleKind?: "ask" | "judge", limits: { maxActiveChecks?: number; maxActiveTasks?: number } = {}, omitSelectedGuard = false, privateRead = false,
  behavior?: { code: string; readResult: "structured-error" | "rejected-error" | "throw" }) {
  const checkCode = behavior?.code ?? code;
  const root = await mkdtemp(join(tmpdir(), "promi-until-task-owner-"));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  for (const dir of requiredDirectories(paths)) await mkdir(dir, { recursive: true });
  const selectedCwd = join(root, "selected-cwd"); await mkdir(selectedCwd);
  const store = SessionStore.load(paths.databaseFile), policies = new ToolPolicyStore(paths.databaseFile);
  if (ruleKind) {
    const state = policies.snapshot();
    const rule: import("@promi/protocol").ToolPolicyRule = ruleKind === "ask"
      ? { id: "check", tools: ["codemode_check"], effect: "ask", when: true }
      : { id: "check", tools: ["codemode_check"], judge: { text: "Requires a paid judge" } };
    policies.replace({ ...state, activePolicyIds: [...state.activePolicyIds, "fixture-unattended"],
      policies: [...state.policies, { id: "fixture-unattended", name: "Fixture unattended", rules: [rule] }] });
  }
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const trust = new TrustedDirectories(paths, {}), sql = new DatabaseSync(paths.databaseFile), clock = new Clock();
  const slots = new PrivateCredentialSlots(config);
  const native = new NativeModels(new NativeModelAuth(config, slots), {
    authContext: { env: async () => undefined, fileExists: async () => false }, // isolated auth lookup, no inherited credentials
  });
  // Explicit metadata-only fixture choice from the real installed catalogue;
  // no provider credentials, substitution policy or inference is performed.
  const fixtureModel = native.models.getModels("openai")[0];
  if (!fixtureModel) throw new Error("Installed fixture catalogue has no OpenAI model");
  const model = { provider: fixtureModel.provider, modelId: fixtureModel.id };
  let runtime: PromiRuntime, authority: NativeUntilTaskAuthority;
  let privateSource: Awaited<ReturnType<typeof privateSourceFixture>> | undefined;
  const workers: { exited: boolean; receipt: Promise<void> }[] = [];
  let markers = 0, inferenceChecks = 0, executes = 0, hooks = 0, leases = 0;
  const waiting = gate(), release = gate();
  let api: Pick<HookApi, "taskId" | "conversationId" | "models"> | undefined;
  let handle: NativeUntilCheckHandle | undefined, scope: HostCheckScope | undefined;
  // Test synchronization only. Every path calls/returns the actual original authority.
  const control: {
    beforeLease?: () => Promise<void>;
    beforeRun?: () => Promise<void>;
    afterRun?: () => Promise<void>;
    finalTx?: (tx: import("@promi/runtime/native").Tx) => Promise<void>;
    failedOpen?: (error: unknown) => Promise<void>;
  } = {};
  const preparations: { timer: number; checks: number; errors: number; deadline: number }[] = [];
  const privateAuthority = new NativePrivateAuthority(native, { assertModelUse: async taskId => {
    inferenceChecks++; const attendance = await resolveUntilOwner(runtime.engine, taskId, bg);
    if (attendance.kind !== "interactive") authority.denyModelUse(taskId);
    throw new Error("Fixture disallows ALL inference");
  } });
  const tool = defineTool({ name: "audited_read", description: "Compiled nonprivate metadata read", replay: "safe",
    parameters: { type: "object", properties: {}, additionalProperties: false }, structuredOutputSchema: { type: "boolean" },
    async execute(_args, actual, ctx) {
      executes++; api = actual;
      const proof = await authority.provePolicy(actual, "audited_read", ctx);
      expect(proof.executionConversationId).toBe(handle!.accepted.selectedConversationId);
      expect((await actual.agent(ctx)).cwd).toBe(selectedCwd);
      expect(await actual.env?.absolutePath(".", ctx)).toEqual({ ok: true, value: selectedCwd });
      expect((await actual.agent(ctx)).callable.some(item => item.name === "audited_read")).toBe(true);
      expect(actual.models).not.toBe(native.models);
      expect(privateAuthority.assertTask(actual.taskId, actual.models).aborted).toBe(false);
      expect((await runtime.engine.getTask(actual.taskId, bg))?.modelOperation?.used).toBe(false);
      expect(actual.models.getModels("openai").length).toBeGreaterThan(0); expect(markers).toBe(0);
      if (inference) {
        const model = actual.models.getModels("openai")[0]!;
        const result = await actual.models.completeSimple(model, { messages: [{ role: "user", content: "Forbidden", timestamp: 0 }] });
        expect(["error", "aborted"]).toContain(result.stopReason);
      }
      if (privateSource) await privateSource.read(actual);
      // Explicit fixture application errors, NOT private authority/source denial.
      if (behavior?.readResult === "throw") throw new Error("Fixture native execute failure");
      if (behavior?.readResult === "structured-error") return { output: [], isError: true, structuredOutput: false };
      if (behavior?.readResult === "rejected-error") return { output: [], isError: true };
      return { output: [], structuredOutput: true };
    },
  });
  const adapter = defineExtension({ name: "test.until-selected-adapter", tools: [tool], hooks: [hook(ToolTask, {
    async afterTool(call, result, actual) {
      if (call.name !== tool.name || (result.isError && !behavior)) return undefined;
      hooks++; api = actual; privateAuthority.assertTask(actual.taskId, actual.models);
      waiting.resolve(); await release.promise;
      // Native retained source/final guards, not the fixture, must reject stale success.
      return behavior ? result : { ...result, structuredOutput: true };
    },
  })] });
  const until = createUntilCodemode({ mode: "product", version: "private-task-v1", tools: [tool.name],
    onWorkerStarted(receipt) { const worker = { exited: false, receipt }; workers.push(worker); void receipt.then(() => { worker.exited = true; }); },
    assertSource(value) { if (value !== checkCode) throw new Error("Unreviewed source"); },
    async assertArguments(name, args) { if (name !== tool.name || JSON.stringify(args) !== "{}") throw new Error("Unreviewed arguments"); },
    async sanitizeToolResult(value) {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid native result");
      return { output: [], diagnostics: [], isError: value.isError === true,
        ...(typeof value.structuredOutput === "boolean" ? { structuredOutput: value.structuredOutput } : {}) };
    }, async sanitizeMachine(value) { return value; },
  });
  const product = nativeScheduleProduct({ row: id => store.get(id), assertAdmission() {},
    sourceOwners: { store, policies, config, trustedDirectories: trust, databaseFile: paths.databaseFile },
    async assertModel(tx, selected) {
      const model = (await tx.doc(AgentDoc, selected)).model;
      if (!model || !native.models.getModels(model.provider).some(m => m.id === model.modelId)) throw new Error("Selected model unavailable");
    },
  });
  const schedules = createSchedules({ product, checks: { native: until.check } });
  const security = durableSecurity({ runtime: () => runtime, store: policies, interactive: () => false,
    cwd: () => selectedCwd, get until() { return authority; },
    async attendance(input, ctx) {
      const value = await resolveUntilOwner(runtime.engine, input.taskId, ctx);
      return value.kind === "until" ? "unattended" : value.kind === "interactive" ? "interactive" : "invalid";
    }, async userMessages() { throw new Error("Until must never request judge/dialog context"); },
    judge() { throw new Error("Until must never obtain a judge"); },
  });
  runtime = await PromiRuntime.open(await openNodeSqliteStorage(join(root, "native.sqlite")), {
    extensions: [schedules.extension, until.extension, adapter], models: native.models, policy: security,
    beginModelOperation: input => privateAuthority.beginModelOperation({ ...input, beforeUse: async () => { await input.beforeUse!(); markers++; } }),
    env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? root }), now: clock.now, setTimer: clock.setTimer,
    settings: { compaction: { enabled: false }, retry: { maxRetries: 0 } },
  });
  runtime.bindLifecycle(schedules); runtime.bindLifecycle(until); until.bindSchedules(schedules, "native");
  const acquireOriginal = schedules.acquireUntilCheckLease.bind(schedules);
  // Install the transparent wrapper before Core captures the original factory method.
  const lease = vi.spyOn(schedules, "acquireUntilCheckLease").mockImplementation(async (...args) => {
    leases++; await control.beforeLease?.(); return acquireOriginal(...args);
  });
  authority = new NativeUntilTaskAuthority({ runtime, schedules, privateAuthority, tools: [tool.name], ...limits,
    registrations: [{ extension: until.extension, tool: until.extension.tools![0]! }, { extension: adapter, tool }] });
  until.bindTaskAuthority(authority);
  const openOriginal = authority.open.bind(authority);
  const acquisition = vi.spyOn(authority, "open").mockImplementation(async (s, ctx, signal) => {
    scope = structuredClone(s);
    const cp = (await runtime.engine.getTask(s.taskId, bg))?.state.checkpoint;
    if (cp && typeof cp === "object" && !Array.isArray(cp) && typeof cp.timer === "number" &&
        typeof cp.checks === "number" && typeof cp.errors === "number" && typeof cp.deadline === "number") {
      preparations.push({ timer: cp.timer, checks: cp.checks, errors: cp.errors, deadline: cp.deadline });
    }
    try {
      const actual = await openOriginal(s, ctx, signal); handle = actual;
      return control.beforeRun || control.afterRun || control.finalTx ? { ...actual,
        run: async args => { await control.beforeRun?.(); const value = await actual.run(args); await control.afterRun?.(); return value; },
        assertTx: async tx => { await actual.assertTx(tx); await control.finalTx?.(tx); },
      } : actual;
    } catch (error) { await control.failedOpen?.(error); throw error; }
  });
  const permissionGuard = runtime.pluginBindings().registry.snapshot().extension("promi.permissions");
  if (!permissionGuard) throw new Error("Actual mandatory native permission extension is missing");
  if (privateRead) privateSource = await privateSourceFixture(runtime, paths, config, privateAuthority);
  const row = store.upsert({ id: "chat", kind: "chat", title: "Private task authority", sessionFile: "", cwd: paths.workspaceDir,
    createdAt: clock.now(), updatedAt: clock.now() });
  const source = await runtime.create(row.id, { cwd: paths.workspaceDir, model, tools: [] });
  await source.commit(async tx => {
    // Actual HOST native transaction, not a public/model extension override.
    // Explicit native host selections must retain the actual mandatory guard.
    await configure(tx, source.id, { extensions: [until.extension, permissionGuard], tools: [] });
    Object.assign(await tx.doc(ProductChat, source.id), { phase: "ready", publicId: row.id, rowIdentity: rowIdentity(row) });
    await ready(tx, source.id, row.id, rowIdentity(row));
  }, bg);
  const jobs = new Map<TaskId, { source: ConversationId; request: string }>();
  async function scheduleOn(owner: ConversationId, request: string) {
    const id = await schedules.schedule(owner, { kind: "until", requestId: request, title: "Private", reminder: "Never delivered in this fixture",
      at: clock.now() + 1000, everyMs: 300000, maxChecks: 2, timeoutMs: 60000, check: "native", version: until.check.version, args: until.prepare(checkCode) });
    jobs.set(id, { source: owner, request });
    await expect.poll(async () => (await runtime.engine.getTask(id, bg))?.state.status).toBe("sleeping"); return id;
  }
  const task = await scheduleOn(source.id, "private");
  let serial = 0;
  const replace = () => forkProduct(runtime, row.id, rowIdentity(row), { publicId: row.id, rowIdentity: rowIdentity(row), replace: true,
    creation: hash({ selected: ++serial }), change: { cwd: selectedCwd, model, tools: [tool, until.extension.tools![0]!], extensions: [until.extension, adapter, ...(omitSelectedGuard ? [] : [permissionGuard])] } });
  const selected = await replace();
  let serialize: (() => void) | undefined;
  const Probe = defineDoc<{ n: number }>({ kind: "test.until-task-final-writer", version: 1, scope: "session", initial: () => ({ n: 0 }),
    checkpointWhen() { const action = serialize; serialize = undefined; action?.(); return true; } });
  await runtime.engine.commit(async tx => { (await tx.doc(Probe)).n = 1; }, bg);
  await runtime.engine.commit(async tx => { expect((await tx.doc(Probe)).n).toBe(1); }, bg);
  const checkpoint = async (id = task) => (await runtime.engine.getTask(id, bg))?.state.checkpoint;
  const tick = () => { clock.advance(1000); runtime.resume(); };
  const waitCheck = async (id = task) => {
    // This runs for 1,001 real lifetimes. Observe completion promptly without
    // weakening the deadline or simulating completion of the underlying task.
    await expect.poll(async () => {
      const cp = await checkpoint(id); return cp && typeof cp === "object" && !Array.isArray(cp) ? cp.checks : undefined;
    }, { timeout: 15000, interval: 10 }).toBe(1); return checkpoint(id);
  };
  async function cancel(id: TaskId) { const job = jobs.get(id); if (job) { await schedules.cancel(job.source, job.request); jobs.delete(id); } }
  return { runtime, schedules, until, authority, privateAuthority, native, config, trust, sql, paths, selectedCwd, row, source, selected,
    task, adapter, waiting, release, acquisition, lease, Probe, control, preparations, openOriginal, replace, tick, start: tick, checkpoint, waitCheck, cancel,
    async scheduleNext(request: string) {
      const owner = (await runtime.engine.snapshot(ConversationDirectory, bg))?.chats.find(c => c.publicId === row.id)?.id;
      if (!owner) throw new Error("Actual selected root missing"); return scheduleOn(owner, request);
    },
    async waitHook() { await expect.poll(() => hooks, { timeout: 15000 }).toBeGreaterThan(0); await waiting.promise; },
    async settled() { release.resolve(); return waitCheck(); },
    api: () => { if (!api) throw new Error("Actual task not entered"); return api; },
    handle: () => { if (!handle) throw new Error("Original handle absent"); return handle; },
    scope: () => { if (!scope) throw new Error("Actual check scope absent"); return scope; },
    stats: () => ({ markers, inferenceChecks, executes, hooks }), leaseCount: () => leases, workers,
    privateSource: () => { if (!privateSource) throw new Error("No private source fixture"); return privateSource; },
    arm(action: () => void) { serialize = action; },
    async close() {
      release.resolve(); acquisition.mockRestore(); lease.mockRestore();
      try { for (const id of [...jobs.keys()]) await cancel(id); await privateSource?.close(); await runtime.close(); }
      finally { authority.close(); privateAuthority.close(); native.close(); await until.close(); config.close(); policies.close(); store.close(); sql.close(); await rm(root, { recursive: true, force: true }); }
    },
  };
}
