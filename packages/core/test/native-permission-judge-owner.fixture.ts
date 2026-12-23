// UNRUN. Real SQLite/runtime/tasks/Models/private/root authority/policy integration fixture.
// ONLY classifier responses are synthetic; no HTTP, account, paid inference or live profile.
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { openPromiRuntime } from "@promi/runtime/node";
import type { PermissionPolicy, PromiRuntime } from "@promi/runtime";
import type { GenerationWaitProbe } from "./native-generation-toolwait.fixture.js";
import { context, defineDoc, defineExtension, defineTask, defineTool, hook, NestedCallDoc, ToolTask, GenerationTask,
  type TaskId, type ConversationId } from "@promi/runtime/native";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, typesafeProvider, type ClassifierResult, type Models, type Provider } from "@promi/runtime/models";
import { afterEach, expect } from "vitest";
import { NativePermissionJudgeOwner } from "../src/core/security/permission-judge-owner.js";
import { NativeCoreRecoverySource } from "../src/core/lifecycle/recovery-source.js";
import { durableSecurity } from "../src/core/security/durable-security.js";
import { NativeRootCallAuthority } from "../src/core/system/product-tools/root-call-authority.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { SessionStore } from "../src/core/chats/session-store.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";
import { AutomationStore } from "../src/features/automations/store.js";
import { AutomationManager } from "../src/features/automations/manager.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { ProductChat, ready, rowIdentity } from "../src/core/system/product-tools/state.js";

export const bg = context.BACKGROUND_CONTEXT;
export function gate() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const Caller = defineTask<null, { phase: "start" } | { phase: "done" }, string>({
  name: "test.ordinary-permission-caller", version: 1, initial: () => ({ phase: "start" }),
  phases: {
    start: (t, r, ctx) => r.commit(async tx => {
      const slot = await tx.doc(NestedCallDoc, t.id, "call", null);
      slot.taskId = await tx.createTask(ToolTask, { kind: "nested", parent: t.id, parentCallId: "ordinary", key: "call", progress: false,
        call: { type: "toolCall", id: `ordinary-${t.id}`, name: "threads", arguments: { kind: "metadata" } } },
      { ownership: { kind: "task", taskId: t.id } });
      return { status: "waiting", checkpoint: { phase: "done" }, on: [slot.taskId], policy: "allSettled" };
    }, ctx),
    done: async (t, r, ctx) => {
      const value = (await r.snapshot(NestedCallDoc, t.id, "call", ctx))?.result;
      await r.commit(() => ({ status: "terminal", outcome: { status: "completed", result: JSON.stringify(value) } }), ctx);
    },
  }, abort: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

export async function fixture(options: { choice?: "allow" | "ask"; pauseJudge?: boolean; pauseAfter?: boolean; unattended?: boolean; deny?: boolean; writer?: boolean; useCaller?: boolean; modelIssued?: boolean; transform?: "prepare" | "hook"; spoofBind?: boolean; recoveryV2?: boolean; permissionTtlMs?: number; unsafe?: boolean; pauseApproval?: boolean; modelTag?: string; toolName?: string; generationWait?: GenerationWaitProbe } = {}) {
  const toolName = options.toolName ?? "threads";
  if (options.toolName && !options.modelIssued) throw new Error("Alternate registered-name boundary tests require genuine model-issued provenance");
  const root = await realpath(await mkdtemp(join(tmpdir(), "promi-owned-judge-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: join(root, "no-plugins") } });
  for (const dir of requiredDirectories(paths)) await mkdir(dir, { recursive: true, mode: 0o700 });
  let store = SessionStore.load(paths.databaseFile); cleanup.push(() => store.close());
  let config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  let policies = new ToolPolicyStore(paths.databaseFile); cleanup.push(() => policies.close());
  const state = policies.snapshot();
  policies.replace({ ...state, activePolicyIds: ["owned-judge"], judge: { ...state.judge, model: "scratch-judge/classifier", timeoutMs: 10000 },
    policies: [{ id: "owned-judge", name: "Scratch real store policy", rules: [
      ...(options.deny ? [{ id: "hard-deny", tools: [toolName], effect: "deny" as const, when: true }] : []),
      { id: "judgment", tools: [toolName], judge: { text: "This scratch metadata call needs a decision" } },
    ] }] });
  let automations = new AutomationManager(new AutomationStore(paths.databaseFile), { async execute() { throw new Error("No automation allowed"); } }, new LifecycleGate());
  cleanup.push(() => automations.close());
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(async () => { throw new Error("HTTP prohibited even in this fixture"); }));
  let native = new NativeModels(new NativeModelAuth(config, slots), { authContext: { env: async () => undefined, fileExists: async () => false } });
  cleanup.push(() => native.close());
  const entered = gate(), release = gate(), after = gate(), finish = gate();
  const approvalEntered = gate(), approvalRelease = gate();
  let heldApproval = false;
  cleanup.push(() => approvalRelease.resolve());
  cleanup.push(() => { release.resolve(); finish.resolve(); });
  let classifications = 0, executed = 0, runningProvider = 0, writerAction: (() => void) | undefined;
  // Deterministic scratch provider, NOT native TypeSafe transport/Vault acceptance.
  // Preserve actual native Models dispatch and beforeUse, substitute only provider output.
  const baseline = typesafeProvider().getAllModels?.().find(m => m.type === "classifier");
  if (!baseline || baseline.type !== "classifier") throw new Error("Maintained classifier catalogue missing");
  const classifier = { ...baseline, id: "classifier", provider: "scratch-judge" };
  const faux = fauxProvider({ tokensPerSecond: Infinity });
  const provider: Provider = { ...faux.provider, id: "scratch-judge", name: "Offline synthetic judge",
    getModels: () => [], getAllModels: () => [classifier],
    classify: async (model, request, input): Promise<ClassifierResult> => {
      classifications++; runningProvider++; entered.resolve();
      try {
        if (options.pauseJudge) await new Promise<void>((resolve, reject) => {
          const signal = input?.signal;
          const abort = () => { signal?.removeEventListener("abort", abort); reject(new Error("Scratch provider cancelled")); };
          signal?.addEventListener("abort", abort, { once: true });
          void release.promise.then(() => { signal?.removeEventListener("abort", abort); resolve(); });
          if (signal?.aborted) abort();
        });
        return { api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
          answers: Object.fromEntries(Object.keys(request.questions).map(key => [key, { type: "choice" as const, choice: options.choice ?? "ask", confidence: 1, probabilities: { [options.choice ?? "ask"]: 1 } }])) };
      } finally { runningProvider--; }
    },
  };
  native.setProvider(provider);
  if (options.modelIssued) native.setProvider(faux.provider); // Synthetic native chat generation ONLY.
  const row = { id: randomUUID(), kind: "profile" as const, title: "Scratch", sessionFile: "", createdAt: 1, updatedAt: 1 };
  store.upsert(row);
  type Actual = { id: TaskId; conversation: ConversationId; models: Models; signal: AbortSignal };
  let captured: Actual | undefined, capturedCall: Parameters<PermissionPolicy>[0] | undefined;
  const used: TaskId[] = [], factory: Actual[] = [];
  const policyCalls: { call: Parameters<PermissionPolicy>[0]; phase: Parameters<PermissionPolicy>[3]; invocation: Parameters<PermissionPolicy>[6] }[] = [];
  const policyDecisions: { phase: Parameters<PermissionPolicy>[3]; kind: "allow" | "deny" | "ask"; revision: string; reason?: string }[] = [];
  let current!: { runtime: PromiRuntime; judges: NativePermissionJudgeOwner; roots: NativeRootCallAuthority; privateAuthority: NativePrivateAuthority; close(): Promise<void>; policy: PermissionPolicy };
  const Probe = defineDoc<{ n: number }>({ kind: "test.judge-final-writer", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({ n: 0 }),
    checkpointWhen: () => { const action = writerAction; writerAction = undefined; action?.(); return true; } });
  async function boot() {
    let runtime!: PromiRuntime, judges!: NativePermissionJudgeOwner, roots!: NativeRootCallAuthority;
    const privateAuthority = new NativePrivateAuthority(native, { assertModelUse: async taskId => {
      used.push(taskId); await judges.assertModelUse(taskId); await roots.assertModelUse(taskId);
    } });
    cleanup.push(() => privateAuthority.close());
    const tool = defineTool({ name: toolName, description: "Scratch ordinary metadata",  replay: options.unsafe ? "unsafe" : "safe",
      parameters: { type: "object", properties: { kind: { const: "metadata" }, ...(options.modelIssued ? { tag: { type: "string" } } : {}) }, required: ["kind"], additionalProperties: false },
      ...(options.transform === "prepare" ? { prepareArguments: (args: unknown) => {
        if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
        return { ...args, tag: "effective" };
      } } : {}),
      async execute(_args, api, ctx) {
        executed++;
        if (options.useCaller) {
          const model = api.models.getModelOfType("classifier", "scratch-judge", "classifier");
          if (!model) throw new Error("Scratch caller classifier missing");
          await api.models.classify(model, { state: { scratch: true }, questions: {} }, { signal: ctx.abortSignal });
        }
        if (options.writer) await api.commit(async tx => { (await tx.doc(Probe, api.conversationId)).n++; }, ctx);
        return { output: [{ type: "text", text: "ORIGINAL_ROOT_RESULT" }], ...(options.modelIssued && !options.generationWait ? { control: { terminate: true } } : {}) };
      } });
    const product = defineExtension({ name: "promi.product-tools", tools: [tool], hooks: [
      ...(options.generationWait ? [hook(GenerationTask, options.generationWait.hooks ?? {})] : []),
      hook(ToolTask, {
      beforeTool: (call, api) => {
        capturedCall = call;
        captured = { id: api.taskId, conversation: api.conversationId, models: api.models, signal: privateAuthority.assertTask(api.taskId, api.models) };
        expect(() => privateAuthority.assertTask(api.taskId, native.models)).toThrow();
        if (options.transform === "hook") return { arguments: { ...call.arguments, tag: "effective" } };
      }, afterTool: async (_call, result, _api, ctx) => {
        if (options.pauseAfter) { after.resolve(); await context.awaitWithContext(finish.promise, ctx); }
        return result;
      },
    })] });
    judges = new NativePermissionJudgeOwner({ runtime: () => runtime, privateAuthority, roots: () => roots,
      policy: { allowed: id => id === "scratch-judge", configured: id => id === "scratch-judge" }, recoverUnusedApprovals: options.recoveryV2,
      // Actual expected registration and native secure-transform lease; never a
      // name-only or permissive source predicate. This is a component tool body,
      // not acceptance of the real product threads implementation.
      coreRecoverySource: options.recoveryV2 ? new NativeCoreRecoverySource(product) : undefined,
    });
    const basePolicy = durableSecurity({ runtime: () => runtime, store: policies, interactive: () => !options.unattended,
      cwd: () => paths.workspaceDir, judges, userMessages: async () => ["Read scratch metadata"],
      attendance: async (input, ctx) => {
        try { await roots.proveRoot(input.taskId, input.conversationId, input.models, ctx); return options.unattended ? "unattended" : "interactive"; }
        catch { return "invalid"; }
      },
    });
    // Observes genuine native calls; every decision still goes through durableSecurity
    // and the actual ToolPolicyStore. This is not a permissive policy substitute.
    const policy: PermissionPolicy = async (...args) => {
      policyCalls.push({ call: args[0], phase: args[3], invocation: args[6] });
      const decision = await basePolicy(...args);
      policyDecisions.push({ phase: args[3], kind: decision.kind, revision: decision.revision, ...(decision.kind === "deny" && decision.reason ? { reason: decision.reason } : {}) });
      if (options.pauseApproval && args[3] === "after-approval" && !heldApproval) {
        heldApproval = true; approvalEntered.resolve();
        await context.awaitWithContext(approvalRelease.promise, args[2]);
      }
      // Test-only real expiry deadline; never substitutes a policy verdict or judge.
      return options.permissionTtlMs && decision.kind === "ask" ? { ...decision, ttlMs: options.permissionTtlMs } : decision;
    };
    const opened = await openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") }, {
      models: native.models, modelOperationLifetimeMs: options.modelIssued && !options.generationWait ? 300000 : 1000,
      // Observes the actual factory path, does not construct/mint authority for test callers.
      beginModelOperation: async input => {
        // Set shorter tool/auxiliary budgets BEFORE their first factory opening.
        // The synthetic generation retains its ORIGINAL 300s budget, never renewed.
        const owner = await privateAuthority.beginModelOperation(options.modelIssued && input.purpose !== "generation" ? { ...input, lifetimeMs: 1000 } : input);
        factory.push({ id: input.taskId, conversation: input.conversationId, models: owner.models, signal: owner.signal });
        const probe = options.generationWait;
        if (!probe) return owner;
        probe.owners.push({ id: input.taskId, purpose: input.purpose, lifetimeMs: input.lifetimeMs, models: owner.models, signal: owner.signal });
        const event = (kind: typeof probe.events[number]["kind"]) => probe.events.push({ kind, id: input.taskId, at: performance.now() });
        event("open");
        // Transparent observation of the ACTUAL private/native owner, no substitute grants.
        return { models: owner.models, signal: owner.signal,
          assertCurrent() { owner.assertCurrent(); event("current"); },
          async assertFresh() { await owner.assertFresh(); event("fresh"); },
          dispose() { event("dispose"); owner.dispose(); event("disposed"); },
        };
      },
      extensions: [product, judges.extension, defineExtension({ name: "test.ordinary-judge-caller", tasks: [Caller] })], policy,
    });
    runtime = opened.runtime;
    roots = new NativeRootCallAuthority({ runtime, privateAuthority, store, config, policies, automations,
      trustedDirectories: new TrustedDirectories(paths, {}), enabled: () => true });
    if (options.spoofBind) expect(() => judges.bind(runtime.engine, defineExtension({ name: "promi.permissions" }))).toThrow();
    runtime.bindLifecycle(judges);
    let closed: Promise<void> | undefined;
    const close = () => closed ??= opened.close(); cleanup.push(close);
    return { runtime, judges, roots, privateAuthority, close, policy, product };
  }
  current = await boot();
  const conversation = await current.runtime.create(row.id, { cwd: paths.workspaceDir });
  await conversation.commit(async tx => { Object.assign(await tx.doc(ProductChat, conversation.id), { phase: "ready", publicId: row.id, rowIdentity: rowIdentity(row) });
    await ready(tx, conversation.id, row.id, rowIdentity(row)); (await tx.doc(Probe, conversation.id)).n = 0; }, bg);
  const actual = () => { if (!captured) throw new Error("Actual ToolTask has not started"); return captured; };
  const start = async () => {
    const owner = await current.runtime.engine.conversation(conversation.id, bg);
    if (!owner) throw new Error("Original conversation missing");
    const id = await owner.commit(tx => tx.createTask(Caller, null, { ownership: { kind: "conversation" } }), bg);
    current.runtime.resume(); return { id, result: current.runtime.engine.waitForTask(id, bg) };
  };
  const startModel = async () => {
    if (!options.modelIssued) throw new Error("Model-issued fixture not explicitly selected");
    const model = native.models.getModels(faux.provider.id)[0];
    if (!model) throw new Error("Synthetic chat catalogue missing");
    await conversation.configure({ model: { provider: model.provider, modelId: model.id } }, bg);
    const callId = `model-permission-${randomUUID()}`;
    faux.setResponses([fauxAssistantMessage(fauxToolCall(toolName, { kind: "metadata", tag: options.modelTag ?? "raw" }, { id: callId }), { stopReason: "toolUse" }),
      ...(options.generationWait ? [fauxAssistantMessage("FRESH_SUCCESSOR_RESPONSE")] : [])]);
    const submission = await current.runtime.submit(row.id, { type: "input", content: "Read scratch metadata through real native generation", requestId: randomUUID() });
    return { callId, submission, result: submission.wait(bg) };
  };
  const pendingPermission = async () => {
    // Await native adoption rather than time-based polling or a captured policy callback.
    const receipt = gate(); let id: string | undefined;
    const observation = await current.runtime.engine.observeDoc((await import("@promi/runtime")).Permissions, conversation.id, {
      advance(call) { if (call.kind === "value") { const found = call.value.items.find(i => i.taskId === captured?.id && i.status === "pending"); if (found) { id = found.id; receipt.resolve(); } } },
      end() { receipt.resolve(); },
    }, bg);
    if (!observation) throw new Error("Permission observation unavailable");
    const found = observation.value.items.find(i => i.taskId === captured?.id && i.status === "pending");
    if (found) { id = found.id; receipt.resolve(); }
    try { await receipt.promise; if (!id) throw new Error("Native permission ended without pending receipt"); return id; }
    finally { observation.detach(); }
  };
  const policyABA = () => {
    const peer = new DatabaseSync(paths.databaseFile);
    try { const doc = peer.prepare("SELECT document FROM security_policy_settings WHERE id=1").get()!;
      peer.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(String(doc.document) + " ");
      peer.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(String(doc.document));
    } finally { peer.close(); }
  };
  return { root, paths, row, store, config, policies, native, conversation, start, startModel, policyCalls, policyDecisions,
    lastPolicy() { const observed = policyCalls.at(-1); if (!observed?.invocation) throw new Error("No actual native policy invocation"); return { ...observed, invocation: observed.invocation }; },
    pendingPermission, entered, release, after, finish, approvalEntered, approvalRelease, actual, used, factory, boot,
    get current() { return current; },
    get currentPolicies() { return policies; }, async reopen() { await current.close(); current.privateAuthority.close(); current = await boot(); return current; },
    async reopenAll() {
      await current.close(); current.privateAuthority.close();
      native.close(); await automations.close(); policies.close(); config.close(); store.close();
      // Reopen the actual product SQLite stores too. Do not reseed policies, role,
      // conversation, native tasks, assistants, checkpoints or model-use markers.
      store = SessionStore.load(paths.databaseFile);
      config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
      policies = new ToolPolicyStore(paths.databaseFile);
      automations = new AutomationManager(new AutomationStore(paths.databaseFile), { async execute() { throw new Error("No automation allowed"); } }, new LifecycleGate());
      native = new NativeModels(new NativeModelAuth(config, new PrivateCredentialSlots(config, new VaultStreamingHttp(async () => { throw new Error("HTTP prohibited"); }))), { authContext: { env: async () => undefined, fileExists: async () => false } });
      native.setProvider(provider); if (options.modelIssued) native.setProvider(faux.provider);
      current = await boot(); return current;
    },
    policyABA, mutatePayload() { if (!capturedCall) throw new Error("Actual tool hook absent"); capturedCall.arguments.kind = "changed"; }, armWriter(action: () => void) { writerAction = action; }, count: () => ({ classifications, executed, runningProvider }),
    async judgeTask() {
      // The native graph is active-only. A completed judge is immutable task DATA,
      // not an active graph node or permission to reopen its consumed Models.
      const caller = actual();
      for (const opened of [...factory].reverse()) {
        const record = await current.runtime.engine.getTask(opened.id, bg);
        if (record?.kind === current.judges.task.definition.name && record.owner === caller.id && record.conversationId === caller.conversation) return record;
      }
      throw new Error("Actual owned judge task absent");
    }
  };
}
