import { createHash } from "node:crypto";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  NestedCallDoc, ToolTask,
  type Extension, type Harness, type JsonObject, type ConversationId,
  type NestedToolExecutionResult, type TaskId, type ToolTaskResult, type Tx,
} from "@earendil-works/pi-durable";
import { Schedules, type HostCheckScope, type UntilCheckBinding, type createSchedules } from "./schedules";
import type { ScheduleCheckLease } from "./schedule-targets";
import { preadmissionSelectionChanged } from "./until-admission-retry";
import { occurrenceKey, untilCallTx } from "./until-call-index";
export { occurrenceKey } from "./until-call-index";

export type Attendance =
  | { kind: "interactive" }
  | { kind: "invalid" }
  | { kind: "until"; scope: HostCheckScope; deadline: number; cancelled: boolean };
const object = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const integer = (value: JsonValue | undefined): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Attendance is restriction/classification, NOT an execution-scope grant. */
export async function resolveUntilOwner(engine: Harness, id: TaskId, context: Context): Promise<Attendance> {
  return engine.commit((tx) => resolveUntilOwnerTx(tx, id), context);
}
export async function resolveUntilOwnerTx(tx: Tx, id: TaskId): Promise<Attendance> {
  const seen = new Set<TaskId>();
  let current = id;
  for (let depth = 0; depth < 64; depth++) {
    if (seen.has(current)) return { kind: "invalid" };
    seen.add(current);
    const task = await tx.task(current);
    if (!task) return { kind: "invalid" };
    if (task.kind === "promi.scheduled-return") {
      if (!object(task.input) || task.input.kind !== "until" || task.state.status === "terminal" || task.state.status === "completing") return { kind: "invalid" };
      const cp = task.state.checkpoint;
      if (!object(cp) || cp.phase !== "check" || !integer(cp.at) || !integer(cp.checks) || !integer(cp.deadline)) return { kind: "invalid" };
      if (!task.background || task.owner !== undefined) return { kind: "invalid" };
      const item = (await tx.doc(Schedules, task.conversationId)).items.find(item => item.task === task.id);
      if (!item) return { kind: "invalid" };
      const scope: HostCheckScope = { taskId: task.id, conversationId: task.conversationId, occurrence: cp.at, check: cp.checks + 1 };
      if (item.binding) {
        scope.productBound = true; scope.binding = { source: item.binding.source, publicId: item.binding.publicId, identity: item.binding.identity };
        if (typeof cp.target === "number") scope.targetConversationId = cp.target as ConversationId;
      }
      return { kind: "until", scope, deadline: cp.deadline, cancelled: item.cancelled || task.abortRequested };
    }
    if (task.owner !== undefined) {
      const parent = await tx.task(task.owner);
      if (!parent || parent.conversationId !== task.conversationId) return { kind: "invalid" };
      current = parent.id; continue;
    }
    const conversation = await tx.conversation(task.conversationId);
    if (!conversation) return { kind: "invalid" };
    if (conversation.owner === undefined) return { kind: "interactive" };
    const owner = await tx.task(conversation.owner.taskId);
    if (!owner || owner.conversationId !== conversation.owner.conversationId) return { kind: "invalid" };
    current = owner.id;
  }
  return { kind: "invalid" };
}
export const resolvePolicyAttendance = resolveUntilOwner;
export function unattendedDecision(attendance: Attendance, tool: string, audited: ReadonlySet<string>): "interactive" | "unattended" | "deny" {
  if (attendance.kind === "invalid") return "deny";
  if (attendance.kind === "interactive") return "interactive";
  if (attendance.cancelled || !audited.has(tool)) return "deny";
  if (/^(?:schedule_|subagent_|subagents$|pi\.codemode\.|notify$|automations_|self_|ui$|codemode$)/.test(tool)) return "deny";
  return "unattended";
}

// Existing legacy receipts retain their old hash shape. New receipts pin normalized
// authority independently of the hash, including deadline and accepted prepare target.
function fingerprint(value: JsonValue): string {
  const chunks: string[] = []; let length = 0, nodes = 0;
  const encoder = new TextEncoder();
  // Match the bounded product envelope, including JSON escaping of 60000-char source.
  const put = (s: string) => { length += encoder.encode(s).byteLength; if (length > 1024 * 1024) throw new Error("Until invocation limit"); chunks.push(s); };
  const visit = (v: JsonValue, depth: number) => {
    if (++nodes > 4096) throw new Error("Until invocation node limit");
    if (depth > 32) throw new Error("Until invocation depth limit");
    if (v === null || typeof v === "boolean" || typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) { put(JSON.stringify(v)); return; }
    if (Array.isArray(v)) { put("["); v.forEach((item, i) => { if (i) put(","); visit(item, depth + 1); }); put("]"); return; }
    if (object(v) && Object.getPrototypeOf(v) === Object.prototype) {
      put("{"); Object.keys(v).sort().forEach((key, i) => { if (i) put(","); put(JSON.stringify(key)); put(":"); visit(v[key]!, depth + 1); }); put("}"); return;
    }
    throw new Error("Until invocation must be JSON");
  };
  visit(value, 0); return createHash("sha256").update(chunks.join("")).digest("hex");
}
function sameScope(a: HostCheckScope, b: HostCheckScope) {
  return a.taskId === b.taskId && a.conversationId === b.conversationId && a.occurrence === b.occurrence && a.check === b.check;
}
function detachAccepted(value: UntilCheckBinding): UntilCheckBinding {
  const s = value.scope;
  return { deadline: value.deadline, selectedConversationId: value.selectedConversationId, productBound: value.productBound,
    scope: { taskId: s.taskId, conversationId: s.conversationId, occurrence: s.occurrence, check: s.check,
      ...(s.binding ? { binding: { source: s.binding.source, publicId: s.binding.publicId, identity: s.binding.identity } } : {}),
      ...(s.targetConversationId === undefined ? {} : { targetConversationId: s.targetConversationId }),
      ...(s.productBound ? { productBound: true as const } : {}) } };
}
function sameAccepted(a: UntilCheckBinding, b: UntilCheckBinding) {
  return sameScope(a.scope, b.scope) && a.deadline === b.deadline && a.productBound === b.productBound &&
    a.selectedConversationId === b.selectedConversationId && a.scope.targetConversationId === b.scope.targetConversationId &&
    a.scope.binding?.source === b.scope.binding?.source && a.scope.binding?.identity === b.scope.binding?.identity && a.scope.binding?.publicId === b.scope.binding?.publicId;
}
export interface IndexedUntilCall {
  rootTaskId: TaskId<ToolTaskResult>;
  accepted: UntilCheckBinding;
  /** Only present in actual product mode. NOT a complete native boundary: parent must
   * separately supply retained observations and a synchronous final writer assertion. */
  executionConversationId?: ConversationId;
  assertExecutionScope(tx: Tx): Promise<void>;
}

/** Native admission/index primitive. Product native execution remains disabled in the
 * until factory until retained/final guards are implemented. No publicIdentity alias. */
export function createScheduledToolBridge(options: { restricted?: boolean } = {}) {
  let engine: Harness | undefined;
  let schedules: ReturnType<typeof createSchedules> | undefined;
  const requireEngine = () => { if (!engine) throw new Error("Until bridge not bound"); return engine; };
  async function read(tx: Tx, expected: HostCheckScope): Promise<UntilCheckBinding> {
    const host = requireEngine();
    if (schedules) { schedules.assertBoundTo(host); return schedules.readUntilCheckTx(tx, expected); }
    // Existing host-only fixtures are supported; persisted product work never falls back.
    const attendance = await resolveUntilOwnerTx(tx, expected.taskId);
    if (attendance.kind !== "until" || attendance.cancelled || !sameScope(attendance.scope, expected)) throw new Error("Until owner unavailable");
    if (attendance.scope.productBound || attendance.scope.binding || expected.productBound || expected.binding || expected.targetConversationId !== undefined) throw new Error("Product until schedules are not bound");
    return { scope: attendance.scope, deadline: attendance.deadline, selectedConversationId: expected.conversationId, productBound: false };
  }
  async function indexedTx(tx: Tx, id: TaskId): Promise<{ rootTaskId: TaskId<ToolTaskResult>; accepted: UntilCheckBinding }> {
    const attendance = await resolveUntilOwnerTx(tx, id);
    if (attendance.kind !== "until" || attendance.cancelled) throw new Error("Until owner unavailable");
    const scope = attendance.scope;
    const { key, identity: index, nested } = await untilCallTx(tx, scope);
    if (!index.task || !index.fingerprint || nested.taskId !== index.task) throw new Error("Until root index unavailable");
    const current = await read(tx, scope);
    if (current.productBound && current.selectedConversationId !== current.scope.targetConversationId) throw new Error("Accepted until target changed");
    if (!index.accepted && current.productBound) throw new Error("Product until receipt is unbound");
    if (index.accepted && !sameAccepted(index.accepted, current)) throw new Error("Until accepted binding changed");
    const root = await tx.task(index.task);
    if (!root || root.kind !== ToolTask.definition.name || root.owner !== scope.taskId || root.conversationId !== scope.conversationId || root.abortRequested) throw new Error("Until root ownership mismatch");
    if (root.state.status !== "terminal") {
      const input = root.input;
      if (!object(input) || input.kind !== "nested" || input.parent !== scope.taskId || input.key !== key || input.parentCallId !== `scheduled-return:${scope.taskId}` ||
          !object(input.call) || input.call.id !== `scheduled-return:${scope.taskId}/${key}` || typeof input.call.name !== "string" || !object(input.call.arguments)) throw new Error("Until root input mismatch");
      if (current.productBound && input.restricted !== 1) throw new Error("Product until root is not restricted");
      const args = copyJson(input.call.arguments);
      if (fingerprint({ scope: { ...current.scope }, tool: input.call.name, args }) !== index.fingerprint) throw new Error("Until root invocation mismatch");
    }
    // Descendants must be actual nested ToolTasks, with real owner edges AND the
    // corresponding native NestedCallDoc edge. Merely reaching a schedule is not proof.
    let cursor = id;
    const seen = new Set<TaskId>();
    for (let depth = 0; cursor !== index.task; depth++) {
      if (depth >= 64 || seen.has(cursor)) throw new Error("Until ancestry cycle");
      seen.add(cursor);
      const child = await tx.task(cursor);
      if (!child || child.kind !== ToolTask.definition.name || child.conversationId !== scope.conversationId || child.owner === undefined || child.abortRequested || child.state.status === "terminal" || child.state.status === "completing") throw new Error("Until descendant unavailable");
      const input = child.input;
      if (!object(input) || input.kind !== "nested" || input.parent !== child.owner || typeof input.key !== "string" || !input.key ||
          !object(input.call) || input.call.id !== `${input.parentCallId}/${input.key}` || (current.productBound && input.restricted !== 1)) throw new Error("Until nested input mismatch");
      const parent = await tx.task(child.owner);
      if (!parent || parent.kind !== ToolTask.definition.name || parent.conversationId !== scope.conversationId || parent.abortRequested || parent.state.status === "terminal" || parent.state.status === "completing") throw new Error("Until nested parent unavailable");
      if (!object(parent.input) || !object(parent.input.call) || input.parentCallId !== parent.input.call.id) throw new Error("Until nested call identity mismatch");
      if ((await tx.doc(NestedCallDoc, parent.id, input.key, null)).taskId !== child.id) throw new Error("Until nested index mismatch");
      cursor = parent.id;
    }
    return { rootTaskId: index.task, accepted: detachAccepted(index.accepted ?? current) };
  }
  const bridge = {
    bindSchedules(actual: ReturnType<typeof createSchedules>) {
      if (schedules && schedules !== actual) throw new Error("Until schedules already bound");
      if (engine) actual.assertBoundTo(engine);
      schedules = actual;
    },
    bind(harness: Harness, guard: Extension) {
      if (guard.name !== "promi.permissions") throw new Error("Mandatory permission guard missing");
      if (engine && engine !== harness) throw new Error("Until bridge already bound");
      engine = harness;
      // Lifecycle binding may precede schedules.bind; checked on every use instead.
    },
    async admit(scope: HostCheckScope, tool: string, args: JsonObject, context: Context, lease?: ScheduleCheckLease): Promise<TaskId<ToolTaskResult>> {
      const host = requireEngine();
      if (!tool || tool.length > 200) throw new Error("Invalid tool name");
      const detached = copyJson(args);
      if (!object(detached)) throw new Error("Until arguments must be an object");
      // Bound size/JSON validation occurs before any transaction/input persistence.
      fingerprint({ tool, args: detached });
      return host.commit(async tx => {
        const { key, identity, nested, admitted } = await untilCallTx(tx, scope);
        const accepted = await read(tx, scope);
        if (accepted.productBound && accepted.selectedConversationId !== accepted.scope.targetConversationId) {
          if (admitted) throw new Error("Accepted until target changed");
          preadmissionSelectionChanged(accepted.scope);
        }
        // Preserve the genuine EMPTY-index selection retry above, before a revoked
        // original lease can turn it into a generic failure. No input/index write yet.
        if (lease) {
          await lease.assertTx(tx);
          if (!sameAccepted(lease.accepted, accepted)) throw new Error("Until lease binding mismatch");
        }
        const hash = fingerprint({ scope: { ...accepted.scope }, tool, args: detached });
        if (admitted) {
          if (identity.fingerprint !== hash || identity.task === undefined || nested.taskId !== identity.task) throw new Error("Until invocation conflict");
          if (accepted.productBound && !identity.accepted) throw new Error("Product until receipt is unbound");
          const indexed = await indexedTx(tx, identity.task);
          if (!sameAccepted(indexed.accepted, accepted)) throw new Error("Until invocation scope conflict");
          return identity.task;
        }
        if (accepted.productBound && !options.restricted) throw new Error("Product until requires restricted native admission");
        const parentCallId = `scheduled-return:${scope.taskId}`;
        const id = await tx.createTask(ToolTask, {
          kind: "nested", parent: scope.taskId, parentCallId, key,
          call: { type: "toolCall", id: `${parentCallId}/${key}`, name: tool, arguments: detached }, progress: false,
          ...(options.restricted ? { restricted: 1 as const } : {}),
        }, { conversationId: accepted.scope.conversationId, ownership: { kind: "task", taskId: accepted.scope.taskId } });
        identity.fingerprint = hash; identity.task = id; identity.accepted = detachAccepted(accepted); nested.taskId = id;
        return id;
      }, context, { beforeCommit: lease?.assertCurrent });
    },
    async resolveIndexedCallTx(tx: Tx, id: TaskId): Promise<IndexedUntilCall> {
      const value = await indexedTx(tx, id);
      const expected = detachAccepted(value.accepted), rootTaskId = value.rootTaskId;
      return {
        rootTaskId, accepted: detachAccepted(expected),
        ...(expected.productBound ? { executionConversationId: expected.selectedConversationId } : {}),
        async assertExecutionScope(nextTx) {
          const next = await indexedTx(nextTx, id);
          if (next.rootTaskId !== rootTaskId || !sameAccepted(next.accepted, expected)) throw new Error("Until execution scope changed");
        },
      };
    },
    async resolveIndexedCall(id: TaskId, context: Context): Promise<IndexedUntilCall> {
      return requireEngine().commit(tx => bridge.resolveIndexedCallTx(tx, id), context);
    },
    async isIndexedRootCall(id: TaskId, context: Context): Promise<boolean> {
      return requireEngine().commit(async tx => {
        try { return (await indexedTx(tx, id)).rootTaskId === id; } catch { return false; }
      }, context);
    },
    async result(scope: HostCheckScope, id: TaskId<ToolTaskResult>, context: Context): Promise<NestedToolExecutionResult> {
      const host = requireEngine();
      await host.waitForTask(id, context);
      return host.commit(async tx => {
        const indexed = await indexedTx(tx, id);
        if (indexed.rootTaskId !== id || !sameScope(indexed.accepted.scope, scope)) throw new Error("Until result scope mismatch");
        if (scope.binding && fingerprint({ ...scope.binding }) !== fingerprint({ ...indexed.accepted.scope.binding! })) throw new Error("Until result binding mismatch");
        if (scope.targetConversationId !== undefined && scope.targetConversationId !== indexed.accepted.scope.targetConversationId) throw new Error("Until result target mismatch");
        const index = await tx.doc(NestedCallDoc, scope.taskId, occurrenceKey(scope), null);
        if (index.taskId !== id || !index.result) throw new Error("Until tool ended without indexed result");
        // Detach the actual typed native DTO before the Chord overlay expires.
        // Preserve branded native IDs and every supported result channel without
        // asserting a generic JsonValue into a native result type.
        const result = index.result;
        return {
          taskId: result.taskId, isError: result.isError,
          diagnostics: result.diagnostics.map(item => ({ severity: item.severity, message: item.message,
            ...(item.code === undefined ? {} : { code: item.code }) })),
          ...(result.structuredOutput === undefined ? {} : { structuredOutput: copyJson(result.structuredOutput) }),
          ...(result.details === undefined ? {} : { details: copyJson(result.details) }),
          ...(result.usage === undefined ? {} : { usage: { ...result.usage, cost: { ...result.usage.cost } } }),
          ...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
        };
      }, context);
    },
    /** Cancellation uses immutable ownership, not revoked selected authority. */
    async abortAndJoin(scope: HostCheckScope, id: TaskId<ToolTaskResult>, context: Context = BACKGROUND_CONTEXT) {
      const host = requireEngine();
      const task = await host.getTask(id, context);
      if (!task || task.owner !== scope.taskId || task.conversationId !== scope.conversationId) throw new Error("Until cancellation owner mismatch");
      await host.abortTask(id, context); await host.waitForTask(id, context);
    },
  };
  return bridge;
}
