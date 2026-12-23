import { randomUUID } from "node:crypto";
import { canonicalSchedule as canonical, parseCheckResult, type PromiRuntime, type createSchedules, type HostCheckScope,
  type ScheduleCheckLease, type UntilCheckBinding } from "@promi/runtime";
import { context, defineDocFamily, NestedCallDoc, ToolTask, createScheduledToolBridge, occurrenceKey, UntilCalls, untilCallTx, readUntilAttemptTx,
  preadmissionSelectionChanged, type UntilTaskAuthority, type UntilTaskCheckRun,
  type HookApi, type Observer, type Observation, type TaskGraph, type TaskId, type ToolTaskResult, type Tx,
  type Harness, type Extension, type ToolRegistration } from "@promi/runtime/native";
import type { NativePrivateAuthority, NativeSourceGuard, RetainedSourceGuard } from "../vault/private-authority.js";
import { NativeUntilPublication } from "./until-publication.js";

const bg = context.BACKGROUND_CONTEXT;
const denied = () => new Error("Native until task authority unavailable or revoked");
const pressure = () => new Error("Native until active capture backpressure");
type Ctx = context.Context;
type Api = Pick<HookApi, "taskId" | "conversationId" | "models">;
type Registration = Readonly<{ extension: Extension; tool: ToolRegistration }>;
function pending<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
/** Immutable cold attempt identity. Presence means consumed even if opening failed,
 * source capture never started, capacity denied, or this issuer was restarted.
 * A fresh native preparation has a DIFFERENT actual Sleeper ID, not a new deadline.
 * This token is private; it is NOT a grant-writing API or a readiness flag. */
const Claims = defineDocFamily<{ issuer?: string; timer?: TaskId; identity?: string; refused?: true }, null>({
  family: true, kind: "promi.native-until-check-claim", version: 1, scope: "task",
  initial: () => ({}), checkpointWhen: () => true,
});
type Attempt = { timer: TaskId; key: string; identity: string };
class Fence implements NativeSourceGuard {
  private controller = new AbortController();
  readonly signal: AbortSignal;
  private checks: (() => void)[] = [];
  private closes: (() => void)[] = [];
  private closed = false;
  observers = 0;
  constructor(signals: AbortSignal[] = []) {
    this.signal = AbortSignal.any([this.controller.signal, ...signals]);
    this.signal.addEventListener("abort", this.dispose, { once: true });
    if (this.signal.aborted) this.dispose();
  }
  add(close: () => void) { if (this.closed) close(); else this.closes.push(close); }
  check(check: () => void) { if (!this.closed) this.checks.push(check); }
  assertCurrent = () => {
    try { this.signal.throwIfAborted(); for (const check of this.checks) check(); this.signal.throwIfAborted(); }
    catch { this.dispose(); throw denied(); }
  };
  // Final source assertions never reenter Harness, Session, auth or inference.
  assertFresh = async () => { this.assertCurrent(); };
  dispose = () => {
    if (this.closed) return; this.closed = true;
    this.signal.removeEventListener("abort", this.dispose);
    this.checks = []; // No original policy/lease/Pin closures in a disposed fence.
    this.controller.abort();
    for (const close of this.closes.splice(0)) { try { close(); } catch { /* Drain every real handle. */ } }
  };
  async observe<T>(attach: (observer: Observer<T>) => Promise<Observation<T> | undefined>, select: (value: T) => unknown) {
    let initial: string | undefined;
    const early: string[] = [];
    const observation = await attach({ advance: call => {
      if (call.kind !== "value" || call.retired) { this.dispose(); return; }
      try {
        const next = canonical(select(call.value));
        if (initial === undefined) { if (early.length >= 32) this.dispose(); else early.push(next); }
        else if (next !== initial) this.dispose();
      } catch { this.dispose(); }
    }, end: this.dispose });
    if (!observation) throw denied();
    this.observers++;
    this.add(() => { this.observers--; observation.detach(); });
    initial = canonical(select(observation.value));
    if (early.some(value => value !== initial)) this.dispose();
    this.assertCurrent(); return observation.value;
  }
}

/** SAME parent's HostCheckRun. Metadata lives through parent's guarded writer,
 * independently of per-call private owners. A run-finally is NOT that boundary. */
export interface NativeUntilCheckHandle extends UntilTaskCheckRun {
  admit(code: string, ctx: Ctx): Promise<TaskId>;
  result(ctx: Ctx): ReturnType<ReturnType<typeof createScheduledToolBridge>["result"]>;
  dispose(): void | Promise<void>;
}
type Pin = { fence: Fence; lease: ScheduleCheckLease; root?: TaskId<ToolTaskResult>; handle: NativeUntilCheckHandle; publication: NativeUntilPublication; registrations: readonly Registration[] };
type CheckCapture = {
  scope: HostCheckScope; opening: Promise<Pin>; settled: boolean; closed: boolean; operations: number;
  fence: Fence; attempt?: Attempt; released: boolean; admitted?: true; publication?: NativeUntilPublication;
};
type TaskCapture = {
  opening: Promise<RetainedSourceGuard>; settled: boolean; closed: boolean;
  fence: Fence; check: CheckCapture;
};

/** PRIVATE selected-check composition. Adapter names never grant private access;
 * original source-only captures come exclusively from the genuine task owner.
 * Active/pending captures only. Immutable native Claims, not Promise tombstones,
 * prevent reacquisition of failed/disposed/accepted preparations after collection. */
export class NativeUntilTaskAuthority implements UntilTaskAuthority {
  private readonly issuer = randomUUID();
  private readonly checks = new Map<string, CheckCapture>();
  private readonly tasks = new Map<TaskId, TaskCapture>();
  private readonly publicationTasks = new Set<TaskId>();
  private readonly bridge = createScheduledToolBridge({ restricted: true });
  // Capture the installed actual factory methods once, never accept a reader or
  // acquisition callback per call or consult a subsequently overwritten property.
  private readonly readCheck: ReturnType<typeof createSchedules>["readUntilCheckTx"];
  private readonly acquireLease: ReturnType<typeof createSchedules>["acquireUntilCheckLease"];
  private closed = false;
  constructor(private readonly o: {
    runtime: PromiRuntime; schedules: ReturnType<typeof createSchedules>; privateAuthority: NativePrivateAuthority;
    /** Compiled audited read-only adapters ONLY. Names confer NO Vault/plugin grants. */
    tools: readonly string[];
    registrations: readonly Registration[];
    allowUnavailableReadSources?: true;
    registrationSources?(captured: readonly Registration[]): readonly Pick<NativeSourceGuard, "signal" | "assertCurrent" | "assertFresh">[];
    /** Bounds on ACTIVE/PENDING work, never cumulative issuance. */
    maxActiveChecks?: number; maxActiveTasks?: number;
  }) {
    if (!o.schedules.productBound || !o.tools.length || new Set(o.tools).size !== o.tools.length ||
        o.tools.some(name => !name || name.length > 200 || forbidden(name)) ||
        (!o.allowUnavailableReadSources && o.registrations.length !== o.tools.length + 1) ||
        o.registrations.length > o.tools.length + 1 || new Set(o.registrations.map(r => r.tool.name)).size !== o.registrations.length ||
        ["codemode_check", ...(o.allowUnavailableReadSources ? [] : o.tools)].some(name => !o.registrations.some(r => r.tool.name === name && r.extension.tools?.includes(r.tool))) ||
        o.registrations.some(r => !["codemode_check", ...o.tools].includes(r.tool.name) || !r.extension.tools?.includes(r.tool)) ||
        !Number.isSafeInteger(o.maxActiveChecks ?? 256) || (o.maxActiveChecks ?? 256) < 1 ||
        !Number.isSafeInteger(o.maxActiveTasks ?? 1024) || (o.maxActiveTasks ?? 1024) < 1) throw denied();
    o.schedules.assertBoundTo(o.runtime.engine);
    this.readCheck = o.schedules.readUntilCheckTx;
    this.acquireLease = o.schedules.acquireUntilCheckLease;
    this.bridge.bindSchedules(o.schedules); o.runtime.bindLifecycle(this.bridge);
  }
  assertBoundTo(engine: Harness, schedules: ReturnType<typeof createSchedules>, tools: readonly string[]) {
    if (engine !== this.o.runtime.engine || schedules !== this.o.schedules || canonical(tools) !== canonical(this.o.tools) || this.closed) throw denied();
  }
  retainedCounts() {
    return Object.freeze({ checks: this.checks.size, pendingChecks: [...this.checks.values()].filter(c => !c.settled).length,
      tasks: new Set([...this.tasks.keys(), ...this.publicationTasks]).size, pendingTasks: [...this.tasks.values()].filter(t => !t.settled).length,
      operations: [...this.checks.values()].reduce((n, c) => n + c.operations, 0),
      observers: [...this.checks.values()].reduce((n, c) => n + c.fence.observers + (c.publication?.observers ?? 0), 0) + [...this.tasks.values()].reduce((n, t) => n + t.fence.observers, 0) });
  }
  private collect() {
    for (const [id, task] of this.tasks) if (task.closed && task.settled) this.tasks.delete(id);
    for (const [key, check] of this.checks) {
      // Once a native root exists, only parent dispose AFTER owned/VM drain may collect.
      if (check.closed && check.settled && check.operations === 0 && (!check.admitted || check.released) && ![...this.tasks.values()].some(t => t.check === check)) this.checks.delete(key);
    }
  }
  private key(scope: HostCheckScope) { return `${scope.taskId}:${occurrenceKey(scope)}`; }

  private async attemptTx(tx: Tx, scope: HostCheckScope): Promise<Attempt> {
    const cp = await readUntilAttemptTx(tx, scope).catch(() => { throw denied(); });
    return { timer: cp.timer, key: `${occurrenceKey(scope)}:prepare:${cp.timer}`,
      identity: canonical({ task: cp.root.id, source: cp.root.conversationId, at: cp.at, check: cp.checks + 1,
        timer: cp.timer, deadline: cp.deadline, errors: cp.errors, target: cp.target ?? null }) };
  }
  /** FIRST asynchronous action of any new opening/refusal. Even a source failure
   * or already-aborted context consumes this proven native attempt durably. Read
   * failures are caught INSIDE the transaction so its immutable claim is stored.
   * A failed native storage commit fails the Harness; no local authority is minted. */
  private async reserve(scope: HostCheckScope, refused: boolean) {
    return this.o.runtime.engine.commit(async tx => {
      const attempt = await this.attemptTx(tx, scope);
      const claim = await tx.doc(Claims, scope.taskId, attempt.key, null);
      const { admitted } = await untilCallTx(tx, scope);
      if (claim.issuer !== undefined || claim.timer !== undefined || claim.identity !== undefined || admitted) throw denied();
      claim.issuer = this.issuer; claim.timer = attempt.timer; claim.identity = attempt.identity;
      if (refused) claim.refused = true;
      let accepted: UntilCheckBinding | undefined;
      try { accepted = await this.readCheck(tx, scope); } catch { /* Claim is still stored: no later baseline. */ }
      return { attempt, accepted };
    }, bg);
  }
  /** Only a concrete SAME native timer + SAME consumed claim + actual factory read
   * + empty Calls/Nested indexes may mint the existing scheduler nominal retry.
   * This is off-line admission handling, NEVER a commit/final guard reentry. */
  private async retrySelection(scope: HostCheckScope, attempt: Attempt | undefined): Promise<void> {
    if (!attempt) return;
    const changed = await this.o.runtime.engine.commit(async tx => {
      try {
        const actual = await this.attemptTx(tx, scope);
        if (actual.timer !== attempt.timer || actual.identity !== attempt.identity || (await untilCallTx(tx, scope)).admitted) return false;
        const claim = await tx.doc(Claims, scope.taskId, attempt.key, null);
        if (claim.issuer !== this.issuer || claim.timer !== attempt.timer || claim.identity !== attempt.identity || claim.refused) return false;
        const current = await this.readCheck(tx, scope);
        return current.productBound && current.selectedConversationId !== current.scope.targetConversationId;
      } catch { return false; }
    }, bg).catch(() => false);
    if (changed) preadmissionSelectionChanged(scope);
  }
  open(scope: HostCheckScope, ctx: Ctx, signal: AbortSignal): Promise<NativeUntilCheckHandle> { return this.openCheck(scope, ctx, signal); }
  openCheck(scope: HostCheckScope, ctx: Ctx, signal?: AbortSignal): Promise<NativeUntilCheckHandle> {
    if (this.closed) return Promise.reject(denied());
    const frozen = structuredClone(scope), key = this.key(frozen);
    let capture = this.checks.get(key);
    if (!capture) {
      if (this.checks.size >= (this.o.maxActiveChecks ?? 256)) {
        // Refusal records DATA only; allocates no fence, observer, lease, Models or
        // owner capture. No lifetime cap. A different genuine preparation can retry.
        return this.reserve(frozen, true).then(() => { throw pressure(); });
      }
      const fence = new Fence([...(ctx.abortSignal ? [ctx.abortSignal] : []), ...(signal ? [signal] : [])]);
      const opening = pending<Pin>();
      const created: CheckCapture = { scope: frozen, fence, settled: false, closed: false, operations: 0, released: false, opening: opening.promise };
      capture = created; this.checks.set(key, created);
      fence.add(() => { created.closed = true; this.collect(); });
      void created.opening.then(() => {}, () => {}).finally(() => { created.settled = true; this.collect(); });
      // Entry/retirement wiring exists BEFORE synchronous original source pinning.
      // Do not defer capture to another microtask and miss a registry incarnation.
      void this.capture(created, ctx).then(opening.resolve, opening.reject);
    }
    const original = capture;
    return original.opening.then(pin => {
      if (canonical(pin.lease.accepted.scope) !== canonical(frozen)) throw denied();
      pin.fence.assertCurrent(); return pin.handle;
    });
  }
  private async operation<T>(capture: CheckCapture, work: () => Promise<T>): Promise<T> {
    capture.operations++;
    try { return await work(); } finally { capture.operations--; this.collect(); }
  }
  private async capture(capture: CheckCapture, ctx: Ctx): Promise<Pin> {
    const scope = capture.scope, fence = capture.fence, engine = this.o.runtime.engine;
    let lease: ScheduleCheckLease | undefined;
    // Pin original real registry sources synchronously BEFORE reservation awaits.
    // Do NOT throw before reserving the native failure/attempt identity.
    let sourceFailed = false;
    let registrations: readonly Registration[] = [];
    let registrationSources: readonly Pick<NativeSourceGuard, "signal" | "assertCurrent" | "assertFresh">[] = [];
    try {
      registrations = Object.freeze([...this.o.registrations]);
      const registry = this.o.runtime.pluginBindings().registry.snapshot(), installed = registry.installed();
      for (const extension of installed) {
        const source = this.o.runtime.captureHostRegistration(extension.name, extension);
        source.signal.addEventListener("abort", fence.dispose, { once: true });
        fence.add(() => source.signal.removeEventListener("abort", fence.dispose)); fence.check(source.assertCurrent);
      }
      fence.check(() => {
        const current = this.o.runtime.pluginBindings().registry.snapshot().installed();
        if (this.closed || current.length !== installed.length || current.some((e, i) => e !== installed[i])) throw denied();
      });
      for (const expected of registrations) {
        if (registry.extension(expected.extension.name) !== expected.extension || !registry.tools().some(r => r.extension === expected.extension && r.tool === expected.tool)) throw denied();
      }
      registrationSources = Object.freeze([...(this.o.registrationSources?.(registrations) ?? [])]);
      for (const source of registrationSources) {
        source.signal.throwIfAborted(); source.assertCurrent();
        fence.check(() => source.assertCurrent());
        source.signal.addEventListener("abort", fence.dispose, { once: true });
        fence.add(() => source.signal.removeEventListener("abort", fence.dispose));
      }
    } catch { sourceFailed = true; }
    try {
      const reserved = await this.reserve(scope, false); capture.attempt = reserved.attempt;
      if (!reserved.accepted) throw denied();
      // Selection may have moved before the first lease call. No source/VM use yet.
      if (reserved.accepted.selectedConversationId !== reserved.accepted.scope.targetConversationId) throw denied();
      if (sourceFailed) throw denied();
      fence.assertCurrent();
      lease = await this.acquireLease(scope, ctx);
      const original = lease, attempt = reserved.attempt;
      fence.add(original.dispose); fence.check(original.assertCurrent);
      original.signal.addEventListener("abort", fence.dispose, { once: true });
      fence.add(() => original.signal.removeEventListener("abort", fence.dispose));
      if (canonical(original.accepted.scope) !== canonical(scope)) throw denied();
      const selected = await engine.conversation(original.accepted.selectedConversationId, ctx);
      if (!selected) throw denied();
      const agent = await selected.agent(ctx);
      const permissionGuard = this.o.runtime.pluginBindings().registry.snapshot().extension("promi.permissions");
      if (!permissionGuard || !agent.extensions.includes(permissionGuard)) throw denied();
      for (const expected of registrations) {
        const definitions = agent.extensions.flatMap(extension => extension.tools ?? []).filter(tool => tool.name === expected.tool.name);
        if (!agent.extensions.includes(expected.extension) || definitions.at(-1) !== expected.tool) throw denied();
        fence.check(this.o.runtime.captureHostRegistration(expected.extension.name, expected.extension).assertCurrent);
      }
      fence.assertCurrent();
      await fence.observe<Readonly<ReturnType<typeof Claims.definition.initial>>>(observer => engine.observeDoc(Claims, scope.taskId, attempt.key, observer, bg), value => {
        if (value.issuer !== this.issuer || value.timer !== attempt.timer || value.identity !== attempt.identity || value.refused) throw denied(); return value;
      });
      const publication = new NativeUntilPublication(engine, this.o.privateAuthority, () => pin.root,
        fence.dispose, this.publicationTasks, this.o.maxActiveTasks ?? 1024);
      capture.publication = publication;
      fence.add(() => publication.dispose()); fence.check(publication.assertCurrent);
      const assertTx = async (tx: Tx) => {
        fence.assertCurrent();
        for (const source of registrationSources) { await source.assertFresh(); fence.assertCurrent(); }
        const actual = await this.attemptTx(tx, scope);
        if (actual.timer !== attempt.timer || actual.identity !== attempt.identity) throw denied();
        await original.assertTx(tx);
        const claim = await tx.doc(Claims, scope.taskId, attempt.key, null);
        if (claim.issuer !== this.issuer || claim.timer !== attempt.timer || claim.identity !== attempt.identity || claim.refused) throw denied();
        await publication.assertTx(tx);
        fence.assertCurrent(); tx.addBeforeCommit(fence.assertCurrent);
      };
      const pin: Pin = { fence, lease: original, handle: undefined!, publication, registrations };
      let index: string | undefined;
      const adopt = (value: Readonly<ReturnType<typeof UntilCalls.definition.initial>>) => {
        if (!value.task) { if (index !== undefined || value.accepted || value.fingerprint) throw denied(); return; }
        if (!value.accepted || !value.fingerprint || canonical(value.accepted) !== canonical(original.accepted)) throw denied();
        const next = canonical(value); if (index !== undefined && index !== next) throw denied();
        index = next; pin.root = value.task; capture.admitted = true;
      };
      const observation = await engine.observeDoc(UntilCalls, scope.taskId, occurrenceKey(scope), {
        advance: call => { if (call.kind !== "value" || call.retired) { fence.dispose(); return; } try { adopt(call.value); } catch { fence.dispose(); } },
        end: fence.dispose,
      }, bg);
      if (!observation) throw denied();
      fence.observers++; fence.add(() => { fence.observers--; observation.detach(); }); adopt(observation.value);
      pin.handle = Object.freeze({ accepted: original.accepted, signal: fence.signal, assertCurrent: fence.assertCurrent, assertTx,
        admit: (code: string, callContext: Ctx) => this.operation(capture, async () => {
          try {
            fence.assertCurrent(); if (typeof code !== "string" || !code.trim() || code.length > 60000) throw denied();
            const id = await this.bridge.admit(scope, "codemode_check", { code }, callContext, { ...original, assertCurrent: fence.assertCurrent, assertTx });
            fence.assertCurrent(); if (pin.root !== id) throw denied(); return id;
          } catch (error) { if (!capture.released) await this.retrySelection(scope, attempt); throw error; }
        }),
        run: (args: import("@promi/runtime/native").JsonValue) => this.operation(capture, async () => {
          // This catch includes a fence revoked BEFORE admit()'s operation wrapper.
          try {
            fence.assertCurrent(); if (typeof args !== "string") throw denied();
            await pin.handle.admit(args, ctx); const result = await pin.handle.result(ctx);
            if (result.isError || result.structuredOutput === undefined) throw denied();
            return parseCheckResult(result.structuredOutput);
          } catch (error) { if (!capture.released) await this.retrySelection(scope, attempt); throw error; }
        }),
        result: (callContext: Ctx) => this.operation(capture, async () => {
          fence.assertCurrent(); if (!pin.root) throw denied();
          const value = await this.bridge.result(scope, pin.root, callContext);
          fence.assertCurrent(); if (!value.isError) publication.completed(); return value;
        }), dispose: () => {
          capture.released = true;
          return this.operation(capture, async () => {
            fence.dispose();
            // Revoked selected/source authority cannot prevent immutable-owned drain.
            // Closing Harness preserves replay; never reopen a proof on interruption.
            if (!pin.root) return;
            const inspection = await engine.inspect(bg).catch(() => undefined);
            if (inspection && inspection.scheduling !== "closing") await this.bridge.abortAndJoin(scope, pin.root, bg);
          });
        },
      });
      await engine.commit(assertTx, ctx, { beforeCommit: fence.assertCurrent }); fence.assertCurrent(); return pin;
    } catch {
      lease?.dispose(); fence.dispose();
      await this.retrySelection(scope, capture.attempt); // only a genuine empty preadmission selection change
      throw denied();
    }
  }
  /** Exact task Models bearer FIRST, never IDs/call-parent strings or fabricated APIs. */
  async proveTask(api: Api, ctx: Ctx) {
    const ownerSignal = this.o.privateAuthority.assertTask(api.taskId, api.models);
    const indexed = await this.o.runtime.engine.commit(tx => this.bridge.resolveIndexedCallTx(tx, api.taskId), ctx);
    ownerSignal.throwIfAborted();
    const capture = this.checks.get(this.key(indexed.accepted.scope));
    if (!capture) { this.o.privateAuthority.revokeTask(api.taskId); throw denied(); }
    const pin = await capture.opening; ownerSignal.throwIfAborted();
    if (pin.root !== indexed.rootTaskId || api.conversationId !== pin.lease.accepted.scope.conversationId ||
        canonical(indexed.accepted) !== canonical(pin.lease.accepted)) { this.o.privateAuthority.revokeTask(api.taskId); throw denied(); }
    pin.fence.assertCurrent();
    let task = this.tasks.get(api.taskId);
    if (!task) {
      if (this.tasks.size >= (this.o.maxActiveTasks ?? 1024)) { this.o.privateAuthority.revokeTask(api.taskId); throw pressure(); }
      const fence = new Fence([pin.fence.signal, ownerSignal]); fence.check(pin.fence.assertCurrent);
      const opening = pending<RetainedSourceGuard>();
      const created: TaskCapture = { check: capture, fence, settled: false, closed: false, opening: opening.promise };
      task = created; this.tasks.set(api.taskId, created);
      // Listener is installed synchronously with insertion, checked immediately,
      // and retained until every pending attachment has returned/detached.
      const retire = () => { created.closed = true; fence.dispose(); this.collect(); };
      ownerSignal.addEventListener("abort", retire, { once: true });
      fence.add(() => { ownerSignal.removeEventListener("abort", retire); created.closed = true; this.collect(); });
      if (ownerSignal.aborted) retire();
      void created.opening.then(() => {}, () => {}).finally(() => { created.settled = true; this.collect(); });
      void this.captureTask(api, pin, fence, ctx).then(opening.resolve, () => {
        this.o.privateAuthority.revokeTask(api.taskId); opening.reject(denied());
      });
    }
    const guard = await task.opening; guard.assertCurrent();
    return { root: pin.root === api.taskId, accepted: pin.lease.accepted, guard,
      executionConversationId: pin.lease.accepted.selectedConversationId, assertExecutionScopeCurrent: guard.assertCurrent,
      assertExecutionScope: async (tx: Tx) => {
        guard.assertCurrent(); await pin.handle.assertTx(tx);
        const next = await this.bridge.resolveIndexedCallTx(tx, api.taskId);
        if (next.rootTaskId !== pin.root || canonical(next.accepted) !== canonical(pin.lease.accepted)) throw denied();
        guard.assertCurrent(); tx.addBeforeCommit(guard.assertCurrent);
      } };
  }
  private async captureTask(api: Api, pin: Pin, fence: Fence, ctx: Ctx): Promise<RetainedSourceGuard> {
    const engine = this.o.runtime.engine;
    try {
      fence.assertCurrent();
      const path = await fence.observe<TaskGraph>(observer => engine.observeTaskGraph(observer, bg), graph => {
        const result: { id: TaskId; owner: TaskId; kind: string }[] = []; let current = api.taskId;
        for (let depth = 0; depth < 64; depth++) {
          const node = graph.tasks[String(current)];
          if (!node || node.kind !== ToolTask.definition.name || node.conversationId !== api.conversationId || node.owner === undefined ||
              node.abortRequested || node.blocked || node.state.status === "completing") throw denied();
          result.push({ id: node.id, owner: node.owner, kind: node.kind }); if (current === pin.root) return result;
          if (result.some(n => n.id === node.owner)) throw denied(); current = node.owner;
        } throw denied();
      });
      let current = api.taskId;
      for (let depth = 0; depth < 64; depth++) {
        const node = path.tasks[String(current)]; if (!node || node.owner === undefined) throw denied();
        const actual = await engine.getTask(current, ctx), input = actual?.input;
        if (!input || typeof input !== "object" || Array.isArray(input) || input.kind !== "nested" || typeof input.key !== "string" || !input.key) throw denied();
        const id = current, parent = node.owner, key = input.key;
        await fence.observe<Readonly<ReturnType<typeof NestedCallDoc.definition.initial>>>(observer => engine.observeDoc(NestedCallDoc, parent, key, observer, bg), value => {
          if (value.taskId !== id) throw denied(); return value.taskId;
        }); if (current === pin.root) break; current = node.owner;
      }
      await engine.commit(async tx => {
        await pin.handle.assertTx(tx); const actual = await this.bridge.resolveIndexedCallTx(tx, api.taskId);
        if (actual.rootTaskId !== pin.root || canonical(actual.accepted) !== canonical(pin.lease.accepted)) throw denied();
      }, ctx, { beforeCommit: fence.assertCurrent });
      // SAME genuine task Models, AFTER original index/ancestry validation and
      // BEFORE any adapter acquire. Independent observers survive normal I/O disposal.
      await pin.publication.capture(api, ctx);
      fence.assertCurrent();
      let adopted = false;
      const retained = this.o.privateAuthority.retainSource(api.taskId, "promi.native-until.original-check", () => { adopted = true; return fence; });
      if (!adopted) fence.dispose(); retained.assertCurrent(); return retained;
    } catch { fence.dispose(); throw denied(); }
  }
  denyModelUse = (taskId: TaskId): never => { this.o.privateAuthority.revokeTask(taskId); throw denied(); };
  async provePolicy(api: Api, name: string, ctx: Ctx) {
    const proof = await this.proveTask(api, ctx);
    if (!(proof.root && name === "codemode_check") && (forbidden(name) || !this.o.tools.includes(name))) throw denied();
    const capture = this.tasks.get(api.taskId)?.check;
    if (!capture) throw denied();
    const pin = await capture.opening;
    const expected = pin.registrations.find(r => r.tool.name === name);
    if (!expected) throw denied();
    this.o.runtime.captureHostRegistration(expected.extension.name, expected.extension).assertCurrent();
    const actual = await this.o.runtime.engine.getTask(api.taskId, ctx), input = actual?.input;
    if (!input || typeof input !== "object" || Array.isArray(input) || !input.call || typeof input.call !== "object" ||
        Array.isArray(input.call) || input.call.name !== name) throw denied();
    proof.guard.assertCurrent();
    return { ...proof, publicId: proof.accepted.scope.binding!.publicId,
      tools: Object.freeze(pin.registrations.map(r => r.tool.name).filter(tool => tool !== "codemode_check")) };
  }
  close() {
    this.closed = true;
    for (const capture of this.checks.values()) capture.fence.dispose();
    for (const task of this.tasks.values()) task.fence.dispose();
    this.collect(); // pending work remains counted until its genuine handles drain
  }
}
function forbidden(name: string) { return /^(?:schedule_|subagent_|subagents$|pi\.codemode\.|models\.|notify$|automations_|automations$|self_|ask_questions$|codemode$|wait$|schedule$|classify$|this_thread$|(?:write|edit|bash)$|promi_(?:write|edit|bash)$)/.test(name); }
