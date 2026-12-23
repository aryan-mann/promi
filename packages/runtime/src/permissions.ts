import { BACKGROUND_CONTEXT as context, type Context } from "@earendil-works/chord/context";
import { isJsonValue } from "@earendil-works/chord/json";
import {
  defineDoc, defineDocFamily, defineExtension, defineTask, hook, ToolTask,
  type ConversationId, type Extension, type Harness, type HookApi, type TaskId, type ToolHookCall, type ToolRegistration,
} from "@earendil-works/pi-durable";
import { createHash } from "node:crypto";
import type { Models } from "@earendil-works/pi-ai/models";
import { canonical } from "./admissions";

/** Reviewed ordinary model-authored core calls only. Names are eligibility DATA,
 * never caller/source authority. Writes/commands qualify only BEFORE native intent;
 * private product actions require their own review contract and are excluded. */
const rawCoreRecoveryTools = Object.freeze(["read", "write", "edit", "ls", "bash", "threads"] as const);
export function isNativeCoreRecoveryTool(name: string): boolean { return rawCoreRecoveryTools.some(tool => tool === name); }

/** Ephemeral host source admission. Never serialized as a capability. */
export type PermissionAttemptAuthority = Readonly<{
  generation: string; source: string; recovered: boolean; signal: AbortSignal; assertCurrent(): void;
  /** Actual current backend cwd, source-pinned by the compiled ordinary-root owner. */
  executionCwd?: string;
}>;
export type PermissionDecision = (
  | { kind: "allow"; revision: string }
  | { kind: "deny"; revision: string; reason?: string }
  | { kind: "ask"; revision: string; summary: string; ttlMs: number }) & { attempt?: PermissionAttemptAuthority };
export type PermissionPolicy = (
  call: ToolHookCall, conversationId: ConversationId, context: Context,
  phase: "initial" | "after-approval" | "execution", taskId: TaskId, models: Models,
  /** Ephemeral proof minted by the actual selected mandatory hook/wrapper, not JSON. */
  invocation?: object,
) => PermissionDecision | Promise<PermissionDecision>;
type Authorization = {
  revision: string; kind: "allow" | "ask"; fingerprint: string;
  parent: { taskId: TaskId; callId: string } | null;
};
export type PermissionReceipt = {
  id: string; taskId: TaskId; sleeper: TaskId<null>; fingerprint: string;
  revision: string; tool: string; summary: string; expiresAt: number;
  status: "pending" | "allow" | "deny" | "expired" | "cancelled";
  attempt?: { semantics: 2; sequence: number; generation: string; source: string; original: string; preview?: string };
};

/** A host UI may dismiss a request without recording a denial. Neither permits execution. */
export type PermissionAnswer = "allow" | "deny" | "cancelled";

function unavailablePermission(status: PermissionReceipt["status"] | undefined): string {
  switch (status) {
    case "deny": return "Permission was denied. The tool did not run.";
    case "expired": return "The approval request expired. The tool did not run.";
    case "cancelled": return "The approval request was cancelled. The tool did not run.";
    default: return "The approval request is no longer current. The tool did not run.";
  }
}

// Identity/binding records and supersessions are write-once; only the current pointer moves.
export const PermissionCurrent = defineDoc<{ sequence: number; current?: string; original?: string }>({
  kind: "promi.permission-current", version: 1, scope: "task", initial: () => ({ sequence: 0 }), checkpointWhen: () => true,
});
type AttemptBinding = Authorization & { taskId: TaskId; conversationId: ConversationId; tool: string; expiresAt?: number; generation: string; source: string; preview?: string };
export const PermissionAttempts = defineDocFamily<{ binding?: AttemptBinding; supersession?: { sequence: number } }, null>({
  family: true, kind: "promi.permission-attempt", version: 1, scope: "conversation",
  history: "latest", fork: "initial", initial: () => ({}), checkpointWhen: () => true,
});

export const Permissions = defineDoc<{ items: PermissionReceipt[] }>({
  kind: "promi.permissions", version: 1, scope: "conversation", history: "latest",
  fork: "initial", initial: () => ({ items: [] }), checkpointWhen: () => true,
});

// Cold immutable audit. V1 stores no arguments; opt-in v2 may carry the explicitly
// bounded raw model-authored action preview, never classifier context or host-resolved credentials.
export const RetiredPermissions = defineDocFamily<{ receipt?: PermissionReceipt }, null>({
  family: true, kind: "promi.permission-retired", version: 1, scope: "conversation",
  history: "latest", fork: "initial", initial: () => ({}), checkpointWhen: () => true,
});

/** Human decisions live before tool intent, survive restart, and apply to one native task only. */
export function createPermissions(policy: PermissionPolicy, now: () => number = Date.now) {
  let engine: Harness | undefined;
  type LiveAttempt = { id: string; authority: PermissionAttemptAuthority; binding: AttemptBinding; sequence: number; original: string };
  const live = new Map<TaskId, LiveAttempt>();
  const warmReceipts = new Set<string>();
  const eligibilityListeners = new Set<() => void>();
  const publishEligibility = () => { for (const listener of eligibilityListeners) { try { listener(); } catch { /* host observation cannot authorize or poison a task */ } } };
  function actionable(receipt: PermissionReceipt) {
    if (!receipt.attempt) return warmReceipts.has(receipt.id); // Re-enter the actual policy hook first.
    const pin = live.get(receipt.taskId);
    if (!pin || pin.id !== receipt.id || pin.authority.generation !== receipt.attempt.generation || pin.authority.source !== receipt.attempt.source ||
      pin.sequence !== receipt.attempt.sequence || pin.original !== receipt.attempt.original || pin.binding.preview !== receipt.attempt.preview ||
      pin.binding.fingerprint !== receipt.fingerprint || pin.binding.revision !== receipt.revision || pin.binding.tool !== receipt.tool || pin.binding.expiresAt !== receipt.expiresAt) return false;
    try { pin.authority.assertCurrent(); return !pin.authority.signal.aborted; } catch { return false; }
  }
  // Fence BEFORE any source/policy revalidation. A cold bridge has no live pin, even
  // before this transaction runs, and cannot display or answer the old receipt.
  async function fenceCold(api: Pick<HookApi, "taskId" | "conversationId">, ctx: Context) {
    if (!engine || live.has(api.taskId)) return;
    const host = engine;
    if (!(await host.snapshot(PermissionCurrent, api.taskId, ctx))?.sequence) return;
    const sleeper = await host.commit(async tx => {
      const pointer = await tx.doc(PermissionCurrent, api.taskId);
      if (!pointer.sequence) return;
      const old = pointer.current;
      pointer.sequence++;
      if (!Number.isSafeInteger(pointer.sequence)) throw new Error("Permission sequence exhausted");
      delete pointer.current;
      if (!old) return;
      const retired = await tx.doc(PermissionAttempts, api.conversationId, old, null);
      if (retired.supersession) throw new Error("Permission already superseded");
      retired.supersession = { sequence: pointer.sequence };
      return (await tx.doc(Permissions, api.conversationId)).items.find(i => i.id === old)?.sleeper;
    }, ctx);
    if (sleeper) { await host.abortTask(sleeper, ctx); await host.waitForTask(sleeper, ctx); }
  }
  const expiry = defineTask<{ id: string; at: number }, { phase: "sleep" } | { phase: "expire" }, null>({
    name: "promi.permission-expiry", version: 1, initial: () => ({ phase: "sleep" }),
    phases: {
      sleep: (task, runtime, ctx) => runtime.sleepUntil(task.input.at, { phase: "expire" }, ctx),
      expire: (task, runtime, ctx) => runtime.commit(async (tx) => {
        const item = (await tx.doc(Permissions, runtime.conversationId)).items.find((item) => item.id === task.input.id);
        if (item?.status === "pending" && (!item.attempt || (await tx.doc(PermissionCurrent, item.taskId)).current === item.id)) item.status = "expired";
        return { status: "terminal", outcome: { status: "completed", result: null } };
      }, ctx),
    },
    abort: (task, runtime, ctx) => runtime.commit(async (tx) => {
      const item = (await tx.doc(Permissions, runtime.conversationId)).items.find((item) => item.id === task.input.id);
      if (item?.status === "pending" && (!item.attempt || (await tx.doc(PermissionCurrent, item.taskId)).current === item.id)) item.status = "cancelled";
      return { status: "terminal", outcome: { status: "aborted" } };
    }, ctx),
  });
  const registrations = new WeakSet<Extension>();
  const securedSources = new WeakMap<ToolRegistration, ToolRegistration>();
  const invocations = new WeakMap<object, { guard: Extension; call: ToolHookCall; taskId: TaskId; models: Models; phase: Parameters<PermissionPolicy>[3]; tool?: ToolRegistration }>();
  async function evaluate(call: ToolHookCall, api: Pick<HookApi, "taskId" | "conversationId" | "models">, ctx: Context, phase: Parameters<PermissionPolicy>[3], guard: Extension, tool?: ToolRegistration) {
    if (!registrations.has(guard)) throw new Error("Unknown permission registration");
    const token = Object.freeze({});
    const models = api.models;
    invocations.set(token, { guard, call, taskId: api.taskId, models, phase, tool });
    try { return await policy(call, api.conversationId, ctx, phase, api.taskId, models, token); }
    finally { invocations.delete(token); }
  }
  async function beforeAttempt(call: ToolHookCall, api: Pick<HookApi, "taskId" | "conversationId" | "models">, ctx: Context, selected: Extension, choice: Exclude<PermissionDecision, { kind: "deny" }>) {
    const host = engine!, authority = choice.attempt!;
    authority.assertCurrent();
    if (authority.recovered && !isNativeCoreRecoveryTool(call.name)) return { block: "Cold recovery is unavailable for this private or unreviewed action" };
    if (authority.recovered && call.name !== "threads" && !authority.executionCwd) return { block: "Exact current execution location is unavailable" };
    const payload = canonical({ name: call.name, arguments: call.arguments });
    const fingerprint = createHash("sha256").update(payload).digest("hex");
    // Recovery is only for exact, ordinary raw model-authored JSON. The source owner
    // certifies raw/effective equality; no host preview resolver or private I/O exists.
    const previewValue = authority.executionCwd ? canonical({ name: call.name, arguments: call.arguments, executionCwd: authority.executionCwd }) : payload;
    const preview = authority.recovered ? previewValue.replace(/[\u007f-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) : undefined;
    if (authority.recovered && (!isJsonValue(call.arguments) || Buffer.byteLength(preview!, "utf8") > 8192)) return { block: "Recovery refused: exact action preview exceeds 8192 UTF-8 bytes or is not JSON. Original action retained." };
    if (!choice.revision || (choice.kind === "ask" && (!choice.summary.trim() || choice.summary.length > 500 || !Number.isSafeInteger(choice.ttlMs) || choice.ttlMs < 1 || choice.ttlMs > 86_400_000))) return { block: "Invalid permission policy" };
    let installed: LiveAttempt | undefined;
    const receipt = await host.commit(async tx => {
      authority.assertCurrent();
      const owner = await tx.task(api.taskId);
      if (!owner || owner.abortRequested || owner.state.status !== "running" || owner.modelOperation?.used !== false) throw new Error("Unused call-phase permission owner unavailable");
      const pointer = await tx.doc(PermissionCurrent, api.taskId);
      if (!pointer.sequence) pointer.sequence = 1;
      const id = `permission:${api.taskId}:attempt:${pointer.sequence}`;
      if (pointer.current && pointer.current !== id) throw new Error("Permission attempt conflict");
      const record = await tx.doc(PermissionAttempts, api.conversationId, id, null);
      const expiresAt = choice.kind === "ask" ? now() + choice.ttlMs : undefined;
      if (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt < 0)) throw new Error("Invalid permission deadline");
      const binding: AttemptBinding = { taskId: api.taskId, conversationId: api.conversationId, tool: call.name, ...(expiresAt !== undefined ? { expiresAt } : {}), revision: choice.revision, kind: choice.kind, fingerprint, parent: call.parent ?? null,
        generation: authority.generation, source: authority.source, ...(preview !== undefined ? { preview } : {}) };
      if (record.supersession || (record.binding && canonical(record.binding) !== canonical(binding))) throw new Error("Immutable permission attempt conflict");
      if (!record.binding) record.binding = binding;
      pointer.current = id; pointer.original ??= id;
      installed = { id, authority, binding, sequence: pointer.sequence, original: pointer.original }; live.set(api.taskId, installed);
      const doc = await tx.doc(Permissions, api.conversationId);
      const previous = doc.items.find(i => i.id === id);
      if (previous) return { ...previous };
      // Archive settled historical attempts, including fenced attempts whose caller
      // is still awaiting its successor. Never discard a running expiry owner.
      const retained: PermissionReceipt[] = [];
      for (const item of doc.items) {
        const task = await tx.task(item.taskId), sleeper = await tx.task(item.sleeper);
        const terminal = task?.state.status === "terminal";
        // Terminal task-scoped documents are retired. Terminal DATA is sufficient
        // to archive its receipt; only a still-live caller needs pointer comparison.
        const superseded = !terminal && item.attempt && (await tx.doc(PermissionCurrent, item.taskId)).current !== item.id;
        if (sleeper?.state.status !== "terminal" || (!superseded && !terminal)) { retained.push(item); continue; }
        const cold = await tx.doc(RetiredPermissions, api.conversationId, item.id, null);
        if (cold.receipt && canonical(cold.receipt) !== canonical(item)) throw new Error("Permission archive conflict");
        if (!cold.receipt) cold.receipt = { ...item };
      }
      doc.items = retained;
      if (choice.kind === "allow") return;
      if (doc.items.length >= 1000) throw new Error("Permission active receipt limit reached");
      const sleeper = await tx.createTask(expiry, { id, at: expiresAt! }, { conversationId: api.conversationId, ownership: { kind: "task", taskId: api.taskId } });
      const receipt: PermissionReceipt = { id, taskId: api.taskId, sleeper, fingerprint, revision: choice.revision, tool: call.name, summary: choice.summary, expiresAt: expiresAt!, status: "pending",
        attempt: { semantics: 2, sequence: pointer.sequence, generation: authority.generation, source: authority.source, original: pointer.original, ...(preview !== undefined ? { preview } : {}) } };
      doc.items.push(receipt); return receipt;
    }, ctx, { beforeCommit: authority.assertCurrent }).catch(error => {
      if (installed && live.get(api.taskId) === installed) live.delete(api.taskId);
      throw error;
    });
    const pin = installed!;
    const retire = () => { if (live.get(api.taskId) === pin) { live.delete(api.taskId); publishEligibility(); } };
    authority.signal.addEventListener("abort", retire, { once: true });
    if (authority.signal.aborted) { retire(); throw new Error("Permission source retired"); }
    if (!receipt) return;
    if (receipt.status !== "pending") await host.abortTask(receipt.sleeper, ctx);
    await host.waitForTask(receipt.sleeper, ctx);
    ctx.abortSignal?.throwIfAborted(); authority.assertCurrent();
    const approved = (await host.snapshot(Permissions, api.conversationId, ctx))?.items.find(i => i.id === receipt.id);
    if (!approved || approved.status !== "allow" || !actionable(approved)) return { block: unavailablePermission(approved?.status) };
    const current = await evaluate(call, api, ctx, "after-approval", selected);
    if (current.kind === "deny" || current.revision !== approved.revision || current.attempt?.generation !== authority.generation || current.attempt?.source !== authority.source) return { block: "Permission source or policy changed" };
    authority.assertCurrent();
  }
  function registration(wraps: Extension["wraps"] = []): Extension {
    // A new native hook closure per real registry incarnation proves the extension
    // the kernel actually SELECTED, not merely one found later by its name.
    const selected: Extension = defineExtension({
    name: "promi.permissions", tasks: [expiry], wraps, hooks: [hook(ToolTask, {
      async beforeTool(call, api, ctx) {
        if (!engine) return { block: "Permission service unavailable" };
        const host = engine;
        await fenceCold(api, ctx);
        const choice = await evaluate(call, api, ctx, "initial", selected);
        if (choice.kind !== "deny" && !choice.attempt && (await host.snapshot(PermissionCurrent, api.taskId, ctx))?.sequence) return { block: "Permission attempt source authority unavailable; legacy authorization cannot replace it" };
        if (choice.attempt && choice.kind !== "deny") return beforeAttempt(call, api, ctx, selected, choice);
        if (!choice.revision || choice.kind === "deny") return { block: choice.kind === "deny" ? (choice.reason ?? "Tool denied by current policy").slice(0, 1000) : "Tool policy is unavailable" };
        const fingerprint = createHash("sha256").update(canonical({ name: call.name, arguments: call.arguments })).digest("hex");
        const authorization = await api.memo<Authorization>("promi.policy.authorization", { revision: choice.revision, kind: choice.kind, fingerprint, parent: call.parent ?? null }, ctx);
        if (authorization.revision !== choice.revision || authorization.fingerprint !== fingerprint || authorization.kind !== choice.kind) return { block: "Tool authority changed before execution intent" };
        if (choice.kind === "allow") return;
        if (!choice.summary.trim() || choice.summary.length > 500 || !Number.isSafeInteger(choice.ttlMs) || choice.ttlMs < 1 || choice.ttlMs > 86_400_000) {
          return { block: "Invalid permission policy" };
        }
        const id = `permission:${api.taskId}`;
        const receipt = await host.commit(async (tx) => {
          const owner = await tx.task(api.taskId);
          if (!owner || owner.abortRequested || owner.state.status === "terminal") throw new Error("Permission owner is inactive");
          const doc = await tx.doc(Permissions, api.conversationId);
          const previous = doc.items.find((item) => item.id === id)
            ?? (await tx.doc(RetiredPermissions, api.conversationId, id, null)).receipt;
          if (previous) {
            if (previous.fingerprint !== fingerprint || previous.revision !== choice.revision) throw new Error("Permission request changed");
            warmReceipts.add(id);
            return { ...previous };
          }
          // Only proven-terminal owners can leave the hot set. In particular, an
          // allowed decision is NOT terminal while safe execution/replay can still use it.
          const retained: PermissionReceipt[] = [];
          for (const item of doc.items) {
            const task = await tx.task(item.taskId), sleeper = await tx.task(item.sleeper);
            if (task?.state.status !== "terminal" || sleeper?.state.status !== "terminal") { retained.push(item); continue; }
            if (item.status === "pending" && !item.attempt) item.status = "cancelled";
            const cold = await tx.doc(RetiredPermissions, api.conversationId, item.id, null);
            if (cold.receipt && canonical(cold.receipt) !== canonical(item)) throw new Error("Permission archive conflict");
            if (!cold.receipt) cold.receipt = { ...item };
          }
          doc.items = retained;
          if (doc.items.length >= 1000) throw new Error("Permission active receipt limit reached");
          const expiresAt = now() + choice.ttlMs;
          if (!Number.isSafeInteger(expiresAt) || expiresAt < 0) throw new Error("Invalid permission deadline");
          const sleeper = await tx.createTask(expiry, { id, at: expiresAt }, {
            conversationId: api.conversationId, ownership: { kind: "task", taskId: api.taskId },
          });
          const receipt: PermissionReceipt = {
            id, taskId: api.taskId, sleeper, fingerprint, revision: choice.revision,
            tool: call.name, summary: choice.summary, expiresAt, status: "pending",
          };
          doc.items.push(receipt);
          warmReceipts.add(id);
          return receipt;
        }, ctx).catch(error => { warmReceipts.delete(id); publishEligibility(); throw error; });
        // A reused legacy receipt may require no durable write. Its genuine policy
        // reentry must still wake the host bridge, without making cold DATA actionable.
        publishEligibility();
        // Reconcile a crash after the decision was committed but before the sleeper was woken.
        try {
          if (receipt.status !== "pending") await host.abortTask(receipt.sleeper, ctx);
          await host.waitForTask(receipt.sleeper, ctx);
        } finally { warmReceipts.delete(id); publishEligibility(); }
        ctx.abortSignal?.throwIfAborted();
        const approved = (await host.snapshot(Permissions, api.conversationId, ctx))?.items.find((item) => item.id === id);
        if (approved?.status !== "allow") return { block: unavailablePermission(approved?.status) };
        // Approval is not an exemption from policy. Revoke on any policy revision change.
        const current = await evaluate(call, api, ctx, "after-approval", selected);
        if (current.kind === "deny" || current.revision !== approved.revision) return { block: "Permission policy changed" };
        return;
      },
    })],
    });
    registrations.add(selected); return selected;
  }
  const extension = registration();
  return {
    extension, registration, actionable, get activeAttempts() { return live.size; },
    subscribeEligibility(listener: () => void) { eligibilityListeners.add(listener); return () => { eligibilityListeners.delete(listener); }; },
    proveInvocation(token: object | undefined, call: ToolHookCall, taskId: TaskId, models: Models, phase: Parameters<PermissionPolicy>[3]) {
      const proof = token && invocations.get(token);
      if (!proof || proof.call !== call || proof.taskId !== taskId || proof.models !== models || proof.phase !== phase) throw new Error("Original native permission invocation unavailable");
      return { guard: proof.guard, tool: proof.tool };
    },
    originalSecuredTool(tool: ToolRegistration) { return securedSources.get(tool); },
    /** Native safe-tool replay resumes AFTER beforeTool. Reauthorize inside execute on every attempt. */
    secure(tool: ToolRegistration): ToolRegistration {
      const secured: ToolRegistration = {
        ...tool,
        async execute(args, api, ctx) {
          if (!engine || !isJsonValue(args) || typeof args !== "object" || args === null || Array.isArray(args)) throw new Error("Tool authority unavailable");
          const pointer = await api.snapshot(PermissionCurrent, api.taskId, ctx);
          if (pointer?.sequence) {
            const blocked = (message: string) => ({ isError: true, diagnostics: [{ severity: "error" as const, code: "blocked", message }] });
            if (!pointer.current) return blocked("Permission attempt was fenced");
            const record = await api.snapshot(PermissionAttempts, api.conversationId, pointer.current, ctx);
            const binding = record?.binding, pin = live.get(api.taskId);
            if (!binding || record?.supersession || !pin || pin.id !== pointer.current || canonical(binding) !== canonical(pin.binding)) return blocked("Cold execution recovery is unavailable");
            if (pin.authority.recovered && (!isNativeCoreRecoveryTool(tool.name) || (tool.name !== "threads" && !pin.authority.executionCwd))) return blocked("Cold action or execution location is not reviewed");
            const call: ToolHookCall = { type: "toolCall", id: api.callId, name: tool.name, arguments: args, ...(binding.parent ? { parent: binding.parent } : {}) };
            const agent = await api.agent(ctx), selected = agent.extensions.at(-1);
            if (!selected || !registrations.has(selected)) return blocked("Selected permission wrapper unavailable");
            const current = await evaluate(call, api, ctx, "execution", selected, tool);
            const fingerprint = createHash("sha256").update(canonical({ name: call.name, arguments: args })).digest("hex");
            if (current.kind === "deny" || current.revision !== binding.revision || fingerprint !== binding.fingerprint ||
              binding.taskId !== api.taskId || binding.conversationId !== api.conversationId ||
              current.attempt?.generation !== binding.generation || current.attempt?.source !== binding.source ||
              (current.kind === "ask" && binding.kind !== "ask")) return blocked("Permission attempt authority changed");
            pin.authority.assertCurrent();
            if (binding.kind === "ask") {
              const receipt = (await api.snapshot(Permissions, api.conversationId, ctx))?.items.find(i => i.id === pointer.current);
              if (!receipt || receipt.status !== "allow" || !actionable(receipt) || receipt.fingerprint !== fingerprint || receipt.revision !== binding.revision) return blocked("No current human permission");
            }
            pin.authority.assertCurrent();
            if (live.get(api.taskId) !== pin) return blocked("Permission attempt retired before dispatch");
            return tool.execute(args, api, ctx);
          }
          const authorization = await api.memo<Authorization>("promi.policy.authorization", ctx);
          const call: ToolHookCall = { type: "toolCall", id: api.callId, name: tool.name, arguments: args, ...(authorization?.parent ? { parent: authorization.parent } : {}) };
          // ToolExecutionApi.agent IS public; HookApi.agent is NOT. Never cast a
          // hook API to TaskRuntime just because current tool.js passes one internally.
          const agent = await api.agent(ctx);
          const selected = agent.extensions.at(-1);
          if (!selected || !registrations.has(selected)) throw new Error("Selected permission wrapper unavailable");
          const current = await evaluate(call, api, ctx, "execution", selected, tool);
          if (current.kind === "deny" || !current.revision) return { isError: true, diagnostics: [{ severity: "error", code: "blocked", message: current.kind === "deny" ? (current.reason ?? "Tool denied by current policy").slice(0, 1000) : "Tool policy is unavailable" }] };
          const fingerprint = createHash("sha256").update(canonical({ name: call.name, arguments: args })).digest("hex");
          if (!authorization || authorization.revision !== current.revision || authorization.fingerprint !== fingerprint || (current.kind === "ask" && authorization.kind !== "ask")) {
            return { isError: true, diagnostics: [{ severity: "error", code: "blocked", message: "Tool authority changed before execution" }] };
          }
          if (authorization.kind === "ask") {
            const receipt = (await api.snapshot(Permissions, api.conversationId, ctx))?.items.find((item) => item.taskId === api.taskId);
            if (receipt?.status !== "allow" || receipt.revision !== current.revision || receipt.fingerprint !== fingerprint) {
              return { isError: true, diagnostics: [{ severity: "error", code: "blocked", message: "This execution has no current human permission" }] };
            }
          }
          return tool.execute(args, api, ctx);
        },
      };
      securedSources.set(secured, tool);
      return secured;
    },
    bind(host: Harness) {
      if (engine && engine !== host) throw new Error("Permission service already bound");
      engine = host;
    },
    async list(conversationId: ConversationId) {
      if (!engine) throw new Error("Permission service unavailable");
      return (await engine.snapshot(Permissions, conversationId, context))?.items ?? [];
    },
    async decide(conversationId: ConversationId, id: string, decision: PermissionAnswer) {
      if (!engine) throw new Error("Permission service unavailable");
      if (decision !== "allow" && decision !== "deny" && decision !== "cancelled") throw new Error("Invalid permission decision");
      const host = engine;
      let assertAttempt: (() => void) | undefined;
      const result = await host.commit(async (tx) => {
        const receipt = (await tx.doc(Permissions, conversationId)).items.find((item) => item.id === id)
          ?? (await tx.doc(RetiredPermissions, conversationId, id, null)).receipt;
        if (!receipt) throw new Error("Unknown permission in this conversation");
        const task = await tx.task(receipt.taskId);
        const active = !!task && !task.abortRequested && task.state.status !== "terminal" && task.state.status !== "completing";
        if (!receipt.attempt && receipt.id !== `permission:${receipt.taskId}`) throw new Error("Versioned permission metadata unavailable");
        // A terminal legacy receipt is immutable audit DATA. Do not reopen its retired
        // task-scoped documents merely to acknowledge the same old decision.
        if (active && !receipt.attempt && (await tx.doc(PermissionCurrent, receipt.taskId)).sequence) throw new Error("Versioned permission metadata unavailable");
        if (receipt.attempt) {
          if (!active || !actionable(receipt)) throw new Error("Permission attempt superseded or awaiting source revalidation");
          const pointer = await tx.doc(PermissionCurrent, receipt.taskId);
          if (pointer.current !== id) throw new Error("Permission attempt superseded or awaiting source revalidation");
          const record = await tx.doc(PermissionAttempts, conversationId, id, null), pin = live.get(receipt.taskId);
          if (!pin || !record.binding || record.supersession || canonical(record.binding) !== canonical(pin.binding)) throw new Error("Immutable permission binding unavailable");
          const pending = receipt.status === "pending";
          // Final guards run after native serialization has revoked transaction drafts.
          // Capture immutable scalar DATA now, never retain a draft into that line.
          const acceptedReceipt: PermissionReceipt = { ...receipt, attempt: { ...receipt.attempt } };
          assertAttempt = () => {
            if (!actionable(acceptedReceipt) || (pending && now() >= acceptedReceipt.expiresAt)) throw new Error("Permission source retired or deadline elapsed before decision acceptance");
          };
        }
        if (receipt.status === decision) return { sleeper: receipt.sleeper, accepted: true };
        if (receipt.status !== "pending") throw new Error("Permission decision conflicts with settled receipt");
        const accepted = active && now() < receipt.expiresAt;
        receipt.status = !active ? "cancelled" : accepted ? decision : "expired";
        return { sleeper: receipt.sleeper, accepted };
      }, context, { beforeCommit: () => assertAttempt?.() });
      await host.abortTask(result.sleeper, context);
      if (!result.accepted) throw new Error("Permission expired or cancelled");
    },
  };
}
