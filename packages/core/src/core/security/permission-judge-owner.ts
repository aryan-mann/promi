import { assertNativePublicationQuiescence, type NativePublicationQuiescence } from "../system/product-tools/publication-quiescence-proof.js";
import { hasActiveNativeSubmissions } from "../system/product-tools/publication-quiescence.js";
import { createHash, randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { canonical, isNativeCoreRecoveryTool, type PermissionAttemptAuthority, type PermissionPolicy, type PromiRuntime } from "@promi/runtime";
import { context, defineDoc, defineExtension, defineTask, type TaskId, type TaskRuntime,
  type ConversationId, type Extension } from "@promi/runtime/native";
import type { Models } from "@promi/runtime/models";
import { createNativeSecurityJudge, type NativeJudgePolicy } from "./judge-binding.js";
import type { SecurityJudge } from "./judge.js";
import type { NativeRootCallAuthority } from "../system/product-tools/root-call-authority.js";
import type { NativePrivateAuthority, RetainedSourceGuard } from "../vault/private-authority.js";
import { NativeHostActionFence } from "../system/product-tools/host-action-fence.js";
import { proveNativePermissionCall, type PermissionPhase } from "./permission-call-proof.js";
import type { NativeCoreRecoverySource } from "../lifecycle/recovery-source.js";

const bg = context.BACKGROUND_CONTEXT;
type Call = Parameters<PermissionPolicy>[0];
type Runtime = TaskRuntime<{ nonce: string }, { phase: "run" }, null, object>;
type Root = Awaited<ReturnType<NativeRootCallAuthority["proveRoot"]>>;
type AppCaller = { root: Root; guard: RetainedSourceGuard };
type Admission = { caller: TaskId; conversation: ConversationId; models: Models; payload: string; provenance: string; calls: Call[];
  root: Root; guard: RetainedSourceGuard; fromMcpApp: boolean; core?: ReturnType<NativeCoreRecoverySource["capture"]>; judge?: SecurityJudge; attempt?: PermissionAttemptAuthority; started: boolean; fallbackStarted?: boolean };
type Flight = { admission: Admission; id?: TaskId<null>; models?: Models; run(r: Runtime, ctx: context.Context): Promise<void> };
const denied = (why?: string) => new Error(`Original private permission judgment unavailable; explicitly retry the tool call${why ? ` (${why})` : ""}`);
// DATA refusal only. A persisted claim is never a grant or a way to find/recreate Models.
const OriginalJudgment = defineDoc<{ nonce?: string; semantics?: 2 }>({ kind: "promi.original-permission-judgment", version: 1,
  scope: "task", initial: () => ({}), checkpointWhen: () => true });

/** Host-private composition, not an extension/plugin capability. Each paid classification is
 * a real descendant task in the SAME conversation. Its actual Models come exclusively from
 * HarnessOptions.beginModelOperation = NativePrivateAuthority.beginModelOperation.
 * Durable input/receipts contain no classifier context, result, Models or authority.
 */
export class NativePermissionJudgeOwner {
  private readonly admissions = new Map<TaskId, Promise<Admission>>();
  private readonly flights = new Map<string, Flight>();
  private binding?: ReturnType<PromiRuntime["capturePermissionRegistration"]>;
  readonly task = defineTask<{ nonce: string }, { phase: "run" }, null>({
    name: "promi.permission-judge", version: 1, initial: () => ({ phase: "run" }),
    phases: { run: async (t, r, ctx) => {
      const flight = this.flights.get(t.input.nonce);
      if (!flight || flight.id !== r.taskId) {
        await r.commit(() => ({ status: "terminal", outcome: { status: "failed", error: { message: "Original private judge closure lost; explicitly retry" } } }), ctx);
        return;
      }
      await this.proveFlight(t.input.nonce, flight, r.taskId, r.models, ctx);
      flight.models = r.models;
      await flight.run(r, ctx);
      flight.admission.guard.assertCurrent();
      await r.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx,
        { beforeCommit: flight.admission.guard.assertCurrent });
    } },
    abort: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
  });
  readonly extension = defineExtension({ name: "promi.permission-judge-owner", tasks: [this.task] });
  constructor(private readonly o: { runtime(): PromiRuntime; privateAuthority: NativePrivateAuthority;
    roots(): NativeRootCallAuthority; policy: NativeJudgePolicy; maxActive?: number; recoverUnusedApprovals?: boolean;
    /** SAME compiled callback used by the ordinary core filesystem/command backend. */
    coreExecutionCwd?(publicId: string): string; coreRecoverySource?: NativeCoreRecoverySource }) {
    const limit = o.maxActive ?? 128;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw denied();
  }

  bind(engine: PromiRuntime["engine"], guard: Extension) {
    if (engine !== this.o.runtime().engine || this.binding) throw denied();
    const runtime = this.o.runtime(), registry = runtime.pluginBindings().registry.snapshot();
    const binding = runtime.capturePermissionRegistration(guard);
    if (registry.extension(this.extension.name) !== this.extension || registry.extension(guard.name) !== guard) throw denied();
    binding.assertCurrent(); this.binding = binding;
  }
  /** SAME owner, fresh guard after host-owned drained publication. No existing caller,
   * flight, approval or private Models is rebaselined. The caller must hold the product
   * admission barrier throughout; a name-equivalent guard/owner is not sufficient. */
  async refreshDrainedBinding(engine: PromiRuntime["engine"], guard: Extension, quiescence?: NativePublicationQuiescence): Promise<void> {
    const runtime = this.o.runtime();
    if (!this.binding || engine !== runtime.engine || this.admissions.size || this.flights.size || runtime.activePermissionAttempts) throw denied("rebind check 1");
    const previous = this.binding;
    if (quiescence) {
      assertNativePublicationQuiescence(quiescence, runtime);
      const inspected = await engine.inspect(bg);
      const activeSubmissions = await hasActiveNativeSubmissions(engine, inspected);
      assertNativePublicationQuiescence(quiescence, runtime);
      if (inspected.scheduling === "closing" || activeSubmissions || this.binding !== previous ||
          this.admissions.size || this.flights.size || runtime.activePermissionAttempts) throw denied("rebind check 2");
      const registry = runtime.pluginBindings().registry.snapshot();
      if (registry.extension(this.extension.name) !== this.extension || registry.extension(guard.name) !== guard) throw denied("rebind check 3");
      const next = runtime.capturePermissionRegistration(guard); next.assertCurrent();
      assertNativePublicationQuiescence(quiescence, runtime);
      if (this.binding !== previous || this.admissions.size || this.flights.size || runtime.activePermissionAttempts) throw denied("rebind check 4");
      this.binding = next; return;
    }
    // Observe the ACTUAL global task graph across asynchronous acquisition/inspection.
    // A task that appears and disappears during the await still poisons this refresh.
    let observedWork = false, ended = false;
    const observation = await engine.observeTaskGraph({
      advance(call) { if (call.kind !== "value" || Object.keys(call.value.tasks).length) observedWork = true; },
      end() { ended = true; },
    }, bg);
    if (!observation) throw denied("rebind check 5");
    try {
      if (Object.keys(observation.value.tasks).length) observedWork = true;
      const inspected = await engine.inspect(bg);
      if (observedWork || ended || inspected.tasks.length || this.binding !== previous ||
          this.admissions.size || this.flights.size || runtime.activePermissionAttempts) throw denied("rebind check 6");
      const registry = runtime.pluginBindings().registry.snapshot();
      if (registry.extension(this.extension.name) !== this.extension || registry.extension(guard.name) !== guard) throw denied("rebind check 7");
      const next = runtime.capturePermissionRegistration(guard);
      next.assertCurrent();
      // No await between the final live-work/source checks and assignment.
      if (observedWork || ended || this.binding !== previous || this.admissions.size || this.flights.size || runtime.activePermissionAttempts) throw denied("rebind check 8");
      this.binding = next;
    } finally { observation.detach(); }
  }
  /** Diagnostic counts only; no IDs, Models, callbacks or results escape. Cold native task
   * receipts never grant inference, even after these active-only maps have retired. */
  get active() { return Object.freeze({ callers: this.admissions.size, judges: this.flights.size }); }

  /** Call for EVERY factory first-use (before roots.assertModelUse). The committed kind is
   * only a routing hint: nonce + exact original closure + parent + actual Models prove use. */
  async assertModelUse(taskId: TaskId): Promise<boolean> {
    const task = await this.o.runtime().engine.getTask(taskId, bg);
    if (!task) throw denied();
    if (task.kind !== this.task.definition.name) return false;
    const input = task.input;
    if (typeof input !== "object" || input === null || Array.isArray(input) || typeof input.nonce !== "string") throw denied();
    const flight = this.flights.get(input.nonce);
    if (!flight || !flight.models) throw denied();
    await this.proveFlight(input.nonce, flight, taskId, flight.models, bg);
    return flight.admission.fromMcpApp;
  }

  /** Authenticated PermissionPolicy entry only. Metadata/source pinning never invokes
   * caller classify/getAuth/private I/O or the first-use marker. No API is fabricated. */
  async admit(call: Call, conversation: ConversationId, taskId: TaskId, models: Models,
    publicId: string, ctx: context.Context, phase: PermissionPhase = "initial", invocation?: object,
    app?: AppCaller): Promise<{ judge?: SecurityJudge; attempt?: PermissionAttemptAuthority }> {
    if (!this.binding) throw denied();
    const signal = this.o.privateAuthority.assertTask(taskId, models);
    let provenance: string;
    let executionTool: ReturnType<PromiRuntime["capturePermissionInvocation"]>["tool"];
    try {
      this.binding.assertCurrent();
      // A nominal token minted by the actual selected native hook (or genuine
      // execution wrapper) proves selection; a registry name/Agent-shaped value cannot.
      const selected = this.o.runtime().capturePermissionInvocation(invocation, call, taskId, models, phase);
      if (selected.guard !== this.binding.guard) throw denied();
      selected.assertCurrent();
      executionTool = selected.tool;
      const conversationHandle = await this.o.runtime().engine.conversation(conversation, ctx);
      const configuredAgent = await conversationHandle?.agent(ctx);
      if (configuredAgent?.extensions.at(-1) !== selected.guard) throw denied();
      provenance = await this.o.runtime().engine.commit(tx => proveNativePermissionCall(tx, taskId, conversation, call, phase, !!app), ctx);
    } catch { this.o.privateAuthority.revokeTask(taskId); throw denied(); }
    let pending = this.admissions.get(taskId);
    if (!pending) {
      if (phase !== "initial" || this.admissions.size >= (this.o.maxActive ?? 128)) throw denied();
      pending = this.capture(call, conversation, taskId, models, publicId, ctx, provenance, app);
      this.admissions.set(taskId, pending);
      signal.addEventListener("abort", () => this.admissions.delete(taskId), { once: true });
      void pending.catch(() => this.o.privateAuthority.revokeTask(taskId));
    }
    const admission = await pending;
    if (admission.models !== models || admission.conversation !== conversation || admission.root.principal.chatId !== publicId ||
      admission.provenance !== provenance || admission.payload !== canonical({ name: call.name, arguments: call.arguments })) {
      this.o.privateAuthority.revokeTask(taskId); throw denied();
    }
    if (!admission.calls.includes(call)) {
      if (admission.calls.length >= 16) { this.o.privateAuthority.revokeTask(taskId); throw denied(); }
      admission.calls.push(call);
    }
    if (admission.attempt?.recovered && phase === "execution" && (!admission.core || executionTool !== admission.core.tool)) {
      this.o.privateAuthority.revokeTask(taskId); throw denied();
    }
    admission.guard.assertCurrent(); return { judge: admission.judge, attempt: admission.attempt };
  }

  private async capture(call: Call, conversation: ConversationId, caller: TaskId, models: Models, publicId: string, ctx: context.Context, provenance: string, app?: AppCaller): Promise<Admission> {
    const payload = canonical({ name: call.name, arguments: call.arguments });
    const nonce = randomUUID();
    const original = await this.o.runtime().engine.commit(async tx => {
      const task = await tx.task(caller);
      if (!task || task.conversationId !== conversation || task.abortRequested || task.state.status === "terminal" || task.state.status === "completing") throw denied();
      const claim = await tx.doc(OriginalJudgment, caller);
      const recovered = claim.nonce !== undefined;
      if (recovered && (!this.o.recoverUnusedApprovals || claim.semantics !== 2 || task.modelOperation?.used !== false)) throw denied();
      if (!recovered) {
        claim.nonce = nonce;
        if (this.o.recoverUnusedApprovals) claim.semantics = 2;
      }
      return { nonce: claim.nonce!, recovered, semantics: claim.semantics };
    }, ctx);
    if (original.recovered) {
      // Only raw model/nested inputs are previewable here. Earlier host argument
      // resolution is NOT a private-action preview contract. Refuse rather than
      // silently consent to hidden effective differences.
      const raw = JSON.parse(provenance).original.call;
      if (!isNativeCoreRecoveryTool(call.name) || !raw || raw.name !== call.name || canonical(raw.arguments) !== canonical(call.arguments)) throw denied();
    }
    const root = app?.root ?? await this.o.roots().proveRoot(caller, conversation, models, ctx);
    if (root.principal.chatId !== publicId || !root.principal.interactive || root.principal.unattended) throw denied();
    const executionCwd = original.recovered && call.name !== "threads" ? this.o.coreExecutionCwd?.(publicId) : undefined;
    if (original.recovered && call.name !== "threads" && (!executionCwd || !isAbsolute(executionCwd))) throw denied();
    root.assertCurrent();
    let core: Admission["core"];
    if (original.recovered) {
      const handle = await this.o.runtime().engine.conversation(conversation, ctx);
      const agent = await handle?.agent(ctx);
      const effective = (call.parent ? agent?.callable : agent?.tools)?.find(tool => tool.name === call.name);
      core = this.o.coreRecoverySource?.capture(this.o.runtime(), call.name, effective);
      // No names-only fallback. The host must bind the exact compiled source;
      // Bash additionally requires its still-unimplemented backend policy contract.
      if (!core) throw denied();
    }
    const runtime = this.o.runtime(), registry = runtime.pluginBindings().registry.snapshot();
    const extensions = registry.installed(), binding = this.binding;
    if (!binding || registry.extension("promi.permissions") !== binding.guard || registry.extension(this.extension.name) !== this.extension) throw denied();
    binding.assertCurrent();
    // Conservative: pin every selected host registration incarnation. Plugin-specific private
    // source/Vault guards remain mandatory on actual I/O, independently of this policy proof.
    const registrations = extensions.map(e => runtime.captureHostRegistration(e.name, e));
    const calls = [call], envelope = canonical({ id: call.id, parent: call.parent ?? null });
    const check = () => {
      app?.guard.assertCurrent(); root.assertCurrent(); binding.assertCurrent(); core?.assertCurrent();
      if (executionCwd !== undefined && this.o.coreExecutionCwd?.(publicId) !== executionCwd) throw denied();
      if (calls.some(call => canonical({ name: call.name, arguments: call.arguments }) !== payload ||
        canonical({ id: call.id, parent: call.parent ?? null }) !== envelope)) throw denied();
      for (const registration of registrations) registration.assertCurrent();
      const current = runtime.pluginBindings().registry.snapshot().installed();
      if (current.length !== extensions.length || current.some((e, i) => e !== extensions[i])) throw denied();
    };
    const fence = new NativeHostActionFence([this.o.privateAuthority.assertTask(caller, models), ...(app ? [app.guard.signal] : []), ...registrations.map(r => r.signal)], check);
    try {
      const claim = await fence.observe<Readonly<ReturnType<typeof OriginalJudgment.definition.initial>>>(observer => runtime.engine.observeDoc(OriginalJudgment, caller, observer, bg), value => ({ nonce: value.nonce, semantics: value.semantics ?? null }));
      if (claim.nonce !== original.nonce || claim.semantics !== original.semantics) throw denied();
      await runtime.engine.commit(async tx => {
        if (await proveNativePermissionCall(tx, caller, conversation, call, "initial", !!app) !== provenance) throw denied();
        check();
      }, ctx);
      check();
      const guard = this.o.privateAuthority.retainSource(caller, "promi.original-permission-judgment", () => fence);
      // Catalogue methods only; this bound view MUST NOT perform paid work on caller Models.
      const metadata = createNativeSecurityJudge(models, this.o.policy);
      const admission: Admission = { caller, conversation, models, payload, provenance, calls, root, guard, core, started: original.recovered, fromMcpApp: !!app };
      if (!original.recovered) admission.judge = { available: metadata.available, inactiveReason: metadata.inactiveReason, fallbackAvailable: metadata.fallbackAvailable,
        complete: (reference, context, signal) => this.classify(admission, reference, context, signal, "complete"),
        classify: (reference, context, signal) => this.classify(admission, reference, context, signal) };
      if (original.semantics === 2) admission.attempt = Object.freeze({
        generation: nonce, source: createHash("sha256").update(provenance).digest("hex"), recovered: original.recovered,
        signal: guard.signal, assertCurrent: guard.assertCurrent, ...(executionCwd !== undefined ? { executionCwd } : {}),
      });
      guard.assertCurrent(); return admission;
    } catch (error) { fence.dispose(); throw error; }
  }

  private async proveFlight(nonce: string, flight: Flight, taskId: TaskId, models: Models, ctx: context.Context) {
    this.o.privateAuthority.assertTask(taskId, models);
    if (models === flight.admission.models || this.flights.get(nonce) !== flight || flight.id !== taskId) throw denied();
    await this.o.runtime().engine.commit(async tx => {
      const task = await tx.task(taskId), caller = await tx.task(flight.admission.caller);
      if (!task || task.kind !== this.task.definition.name || task.owner !== flight.admission.caller || task.conversationId !== flight.admission.conversation ||
        canonical(task.input) !== canonical({ nonce }) || task.abortRequested || task.state.status === "terminal" || task.state.status === "completing" ||
        !caller || caller.abortRequested || caller.state.status === "terminal" || caller.state.status === "completing") throw denied();
      flight.admission.guard.assertCurrent();
    }, ctx);
    flight.admission.guard.assertCurrent();
  }

  private async classify(admission: Admission, reference: string, context_: Parameters<SecurityJudge["classify"]>[1], signal: AbortSignal, method: "classify" | "complete" = "classify") {
    // Detach everything before scheduling; one original closure, one attempt, no recovery.
    const input = structuredClone(context_);
    admission.guard.assertCurrent(); signal.throwIfAborted();
    if ((method === "classify" ? admission.started : admission.fallbackStarted) || this.flights.size >= (this.o.maxActive ?? 128)) throw denied();
    if (method === "classify") admission.started = true;
    else admission.fallbackStarted = true;
    const nonce = randomUUID(), engine = this.o.runtime().engine;
    let result: Awaited<ReturnType<SecurityJudge["classify"]>> | undefined;
    const flight: Flight = { admission, run: async (r, ctx) => {
      const ownerSignal = this.o.privateAuthority.assertTask(r.taskId, r.models);
      // Child has its OWN private factory + native first-use marker + finite budget.
      const fence = new NativeHostActionFence([ownerSignal, admission.guard.signal, signal], admission.guard.assertCurrent);
      this.o.privateAuthority.retainSource(r.taskId, "promi.original-judge-request", () => fence);
      const judge = createNativeSecurityJudge(r.models, this.o.policy);
      const run = judge[method];
      if (!run) throw denied();
      result = await run(reference, input, AbortSignal.any([ownerSignal, admission.guard.signal, signal]));
      admission.guard.assertCurrent();
      await this.proveFlight(nonce, flight, r.taskId, r.models, ctx);
    } };
    this.flights.set(nonce, flight);
    const abort = () => { if (flight.id) void engine.abortTask(flight.id, bg).catch(() => {}); };
    const combined = AbortSignal.any([signal, admission.guard.signal]);
    combined.addEventListener("abort", abort, { once: true });
    try {
      await engine.commit(async tx => {
        const caller = await tx.task(admission.caller);
        if (!caller || caller.abortRequested || caller.state.status === "terminal" || caller.state.status === "completing") throw denied();
        admission.guard.assertCurrent(); combined.throwIfAborted();
        flight.id = await tx.createTask(this.task, { nonce }, { conversationId: admission.conversation,
          ownership: { kind: "task", taskId: admission.caller }, abandonOnRestart: true });
      }, bg, { beforeCommit: admission.guard.assertCurrent });
      if (!flight.id) throw denied();
      if (combined.aborted) abort();
      engine.resume();
      // Background wait JOINS cleanup; cancelling a wait alone would leak active inference.
      const ended = await engine.waitForTask(flight.id, bg);
      combined.throwIfAborted(); admission.guard.assertCurrent();
      if (ended.state.outcome.status !== "completed" || !result) throw denied();
      return result;
    } finally {
      try {
        if (flight.id) {
          const current = await engine.getTask(flight.id, bg);
          if (current && current.state.status !== "terminal") {
            await engine.abortTask(flight.id, bg);
            await engine.waitForTask(flight.id, bg);
          }
        }
      } finally {
        combined.removeEventListener("abort", abort); this.flights.delete(nonce);
        // No cold result/Models retained after join. The caller retains ONLY source proof.
        flight.models = undefined; result = undefined;
      }
    }
  }
}
