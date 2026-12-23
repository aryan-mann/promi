import { z } from "zod";
import type { JsonValue } from "@earendil-works/chord/json";
import { isPreadmissionSelectionChanged } from "./until-admission-retry";
import { retryScheduleMaintenance, registerScheduleMaintenanceRetryOwner } from "./schedule-maintenance-retry";
import { untilCallTx } from "./until-call-index";
import { BACKGROUND_CONTEXT as context, withAbortSignal, type Context } from "@earendil-works/chord/context";
import {
  defineDoc, defineDocFamily, defineExtension, defineTask, LiveDoc,
  type ConversationId, type Extension, type Harness, type SubmissionId, type TaskId, type Tx,
} from "@earendil-works/pi-durable";
import { ScheduleRoots, ScheduleRootIdentity, type ScheduleBinding, type ScheduleProduct, type ScheduleCheckLease, issueScheduleCheckLeaseRequest } from "./schedule-targets";

export type Schedule = {
  requestId: string; title: string; reminder: string; at: number;
} & ({ kind: "once" } | { kind: "repeat"; everyMs: number } | {
  kind: "until"; everyMs: number; check: string; version: string; args: JsonValue;
  maxChecks: number; timeoutMs: number;
});
const checkProgress = z.number().min(0).max(1);
export const checkResultSchema = z.union([checkProgress, z.boolean(), z.object({ progress: checkProgress, note: z.string().max(500).optional() }).strict()]);
export type CheckResult = z.infer<typeof checkResultSchema>;
export function parseCheckResult(value: unknown): CheckResult { return checkResultSchema.parse(value); }
export type HostCheckScope = {
  taskId: TaskId; conversationId: ConversationId; occurrence: number; check: number;
  /** Current selected target at check setup, NOT authority by itself. Restricted evaluator
   * must revalidate binding/current target in its child-creation commit and on capability use. */
  targetConversationId?: ConversationId;
  binding?: ScheduleBinding;
  /** Set by the real scheduler, never a grant supplied by a tool argument. */
  productBound?: true;
};
export type UntilCheckBinding = {
  scope: HostCheckScope;
  deadline: number;
  /** Current resolver result; scope.targetConversationId is the persisted prepare target. */
  selectedConversationId: ConversationId;
  productBound: boolean;
};
/** Private phase plumbing, NOT proof by shape. Production returns a concrete
 * original-source owner; synthetic implementations are metadata-only tests. */
export interface HostCheckRun {
  readonly signal: AbortSignal;
  readonly accepted: UntilCheckBinding;
  run(args: JsonValue): Promise<CheckResult>;
  assertCurrent(): void;
  assertTx(tx: Tx): Promise<void>;
  /** Runs off the native commit line, after acceptance/failure and child drain. */
  dispose(): void | Promise<void>;
}
export interface HostCheck {
  /** Open ONCE before native VM admission; retained through child drain and the
   * guarded parent result writer. Missing is legacy host-only callback plumbing. */
  open?(scope: HostCheckScope, context: Context, signal: AbortSignal): Promise<HostCheckRun>;
  version: string;
  /** Uncheckpointed calls may replay. No dialogs, model work, judge, or detached work.
   * Host must enforce these restrictions on every capability used by this callback.
   * A future codemode adapter must use native ToolTask calls, never tool.execute(). */
  replay: "safe";
  run(args: JsonValue, context: Context, signal: AbortSignal, scope: HostCheckScope): Promise<CheckResult>;
}
type Result = { status: "due" | "matched" | "exhausted" | "check_failed" | "check_unavailable"; checks: number; errors: number; progress?: number; note?: string };
export type ScheduleResult = Result;
export type ScheduleMessage = (schedule: Schedule, result: ScheduleResult, coordinates: { taskId: TaskId; at: number; now: number }) => string;
type Counters = { at: number; checks: number; errors: number };
type State =
  | ({ phase: "wait" } & Counters)
  | ({ phase: "prepare" } & Counters)
  | ({ phase: "check"; deadline: number; timer: TaskId<null>; target?: ConversationId } & Counters)
  | ({ phase: "deliver"; result: Result; accepted?: UntilCheckBinding } & Counters)
  | { phase: "settle"; at: number; submission: SubmissionId; deadline: number; target?: ConversationId };
type Item = { requestId: string; payload: string; task: TaskId<null>; cancelled: boolean; binding?: ScheduleBinding; progress?: number; last?: { submission: SubmissionId; at: number; result: Result; target?: ConversationId } };
export const Schedules = defineDoc<{ items: Item[] }>({
  kind: "promi.schedules", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ items: [] }), checkpointWhen: () => true,
});
// Identity tombstones are cold point reads, not a lifetime-sized UI array.
const RetiredSchedules = defineDocFamily<{ payload?: string; task?: TaskId<null> }, null>({
  family: true, kind: "promi.schedule-retired", version: 1, scope: "conversation",
  history: "latest", fork: "initial", initial: () => ({}), checkpointWhen: () => true,
});
const completed = { status: "terminal", outcome: { status: "completed", result: null } } as const;
const aborted = { status: "terminal", outcome: { status: "aborted" } } as const;
const failed = (message: string) => ({ status: "terminal", outcome: { status: "failed", error: { message } } } as const);

/** Strict JSON, sorted object keys; rejects non-JSON rather than silently dropping fields. */
/** Bounded schedule payload identity, shared with product projection/ownership checks. */
export { canonical as canonicalSchedule };
function canonical(value: unknown, limit = 32768): string {
  const pieces: string[] = [];
  let length = 0;
  const put = (piece: string) => {
    length += piece.length;
    if (length > limit) throw new RangeError("Schedule JSON character limit");
    pieces.push(piece);
  };
  const visit = (value: unknown, depth: number) => {
    if (depth > 64) throw new RangeError("Schedule JSON nesting limit");
    if (value === null || typeof value === "boolean" || typeof value === "string" ||
      (typeof value === "number" && Number.isFinite(value))) { put(JSON.stringify(value)); return; }
    if (Array.isArray(value)) {
      const keys = Reflect.ownKeys(value);
      if (keys.length !== value.length + 1 || keys.some(key => typeof key !== "string" ||
          (key !== "length" && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)))) throw new TypeError("Expected dense JSON array");
      put("[");
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor?.enumerable || !("value" in descriptor)) throw new TypeError("Expected JSON array data");
        if (index) put(","); visit(descriptor.value, depth + 1);
      }
      put("]"); return;
    }
    if (typeof value === "object" && value && Object.getPrototypeOf(value) === Object.prototype) {
      const keys = Reflect.ownKeys(value);
      if (keys.some(key => typeof key !== "string")) throw new TypeError("Expected JSON data keys");
      put("{");
      keys.filter((key): key is string => typeof key === "string").sort().forEach((key, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor?.enumerable || !("value" in descriptor)) throw new TypeError("Expected JSON data property");
        if (index) put(","); put(JSON.stringify(key)); put(":"); visit(Reflect.get(value, key), depth + 1);
      });
      put("}"); return;
    }
    throw new TypeError("Expected JSON");
  };
  visit(value, 0); return pieces.join("");
}
const integer = (n: number, min: number, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
const scheduleKind = "promi.scheduled-return";
const timerKind = "promi.schedule-sleep";

/** Keep both persisted v1 definitions: a blocking wait is owned by its tool,
 * while a check deadline is owned by the background schedule. Pi drives both. */
export function defineScheduleSleeper(name: typeof timerKind | "promi.compat-wait-sleep") {
  return defineTask<{ at: number }, { phase: "sleep" } | { phase: "done" }, null>({
    name, version: 1, initial: () => ({ phase: "sleep" }),
    phases: {
      sleep: (t, r, ctx) => r.sleepUntil(t.input.at, { phase: "done" }, ctx),
      done: (_t, r, ctx) => r.commit(() => completed, ctx),
    },
    abort: (_t, r, ctx) => r.commit(() => aborted, ctx),
  });
}

/** Structural preparation identity only, on the supplied transaction. A claim
 * must be able to consume this attempt even if subsequent source checks fail. */
export async function readUntilAttemptTx(tx: Tx, expected: HostCheckScope) {
  const root = await tx.task(expected.taskId);
  if (!root || root.kind !== scheduleKind || root.conversationId !== expected.conversationId ||
      root.owner !== undefined || !root.background || root.abortRequested ||
      root.state.status === "terminal" || root.state.status === "completing") throw new Error("Until root unavailable");
  const cp = root.state.checkpoint;
  if (!cp || typeof cp !== "object" || Array.isArray(cp) || cp.phase !== "check" ||
      typeof cp.at !== "number" || !integer(cp.at, 0) || typeof cp.checks !== "number" || !integer(cp.checks, 0, 999) ||
      typeof cp.errors !== "number" || !integer(cp.errors, 0) || typeof cp.deadline !== "number" || !integer(cp.deadline, 0) ||
      typeof cp.timer !== "number" || !integer(cp.timer, 1) || cp.at !== expected.occurrence || cp.checks + 1 !== expected.check) throw new Error("Until checkpoint mismatch");
  const timer = await tx.task(cp.timer as TaskId);
  if (!timer || timer.kind !== timerKind || timer.owner !== root.id || timer.conversationId !== root.conversationId) throw new Error("Until timer ownership mismatch");
  const armed = !timer.abortRequested && timer.state.status !== "terminal" && timer.state.status !== "completing";
  return { root, timer: timer.id, armed, at: cp.at, checks: cp.checks, errors: cp.errors, deadline: cp.deadline, target: cp.target };
}

/** Validate the ACTUAL unknown input, not a representative surrogate. Canonical
 * validation checks its complete JSON tree, including the unchanged args value. */
function assertSchedule(s: unknown, product: boolean): asserts s is Schedule {
  const limit = product ? 1024 * 1024 : 32768;
  if (!s || typeof s !== "object" || Array.isArray(s) || Object.getPrototypeOf(s) !== Object.prototype) throw new TypeError("Expected schedule object");
  for (const key of Reflect.ownKeys(s)) {
    const descriptor = Object.getOwnPropertyDescriptor(s, key);
    if (typeof key !== "string" || !descriptor?.enumerable || !("value" in descriptor)) throw new TypeError("Expected schedule JSON data");
  }
  const payload = canonical(s, limit);
  if (payload.length > limit) throw new RangeError("Schedule payload limit");
  if (!s || typeof s !== "object" || Array.isArray(s) || !("kind" in s) ||
      typeof s.kind !== "string" || !["once", "repeat", "until"].includes(s.kind)) throw new TypeError("Schedule kind");
  if (!["kind", "requestId", "title", "reminder", "at"].every(key => Object.hasOwn(s, key)) ||
      !("requestId" in s) || !("title" in s) || !("reminder" in s) || !("at" in s)) throw new TypeError("Invalid schedule text");
  for (const [value, max] of [[s.requestId, 200], [s.title, 120], [s.reminder, product ? 60000 : 16000]] as const) {
    if (typeof value !== "string" || !value.trim() || value.length > max) throw new TypeError("Invalid schedule text");
  }
  if (typeof s.at !== "number" || !integer(s.at, 0, 8_640_000_000_000_000)) throw new RangeError("Invalid deadline");
  if (s.kind !== "once" && (!("everyMs" in s) || typeof s.everyMs !== "number" ||
      !integer(s.everyMs, s.kind === "until" ? 300000 : 1000, 31536000000))) throw new RangeError("Invalid period");
  if (s.kind === "until" && (!("check" in s) || typeof s.check !== "string" || !s.check.trim() || s.check.length > 200 ||
      !("version" in s) || typeof s.version !== "string" || !s.version.trim() || s.version.length > 100 || !Object.hasOwn(s, "args") ||
      !("maxChecks" in s) || typeof s.maxChecks !== "number" || !integer(s.maxChecks, 1, 1000) ||
      !("timeoutMs" in s) || typeof s.timeoutMs !== "number" || !integer(s.timeoutMs, 1, 60000))) throw new RangeError("Invalid check bounds");
  if (s.kind !== "once" && !Object.hasOwn(s, "everyMs")) throw new RangeError("Invalid period");
  if (s.kind === "until" && !["check", "version", "args", "maxChecks", "timeoutMs"].every(key => Object.hasOwn(s, key))) throw new RangeError("Invalid check bounds");
  const fields = new Set(["kind", "requestId", "title", "reminder", "at",
    ...(s.kind === "once" ? [] : ["everyMs"]),
    ...(s.kind === "until" ? ["check", "version", "args", "maxChecks", "timeoutMs"] : [])]);
  if (Object.keys(s).some(key => !fields.has(key))) throw new TypeError("Unknown schedule field");
}
export function validateSchedule(s: unknown, product = false): Schedule {
  assertSchedule(s, product); return structuredClone(s);
}
export function nextOccurrence(at: number, everyMs: number, now: number): number {
  const next = at + Math.max(1, Math.floor((now - at) / everyMs) + 1) * everyMs;
  if (!integer(next, 0)) throw new RangeError("Deadline overflow");
  return next;
}

/** Bounded authoritative task-table read: ignore entire background ownership subtrees.
 * Over-large/corrupt graphs conservatively count as busy rather than admitting early. */
async function ordinaryBusy(tx: Tx, owner: ConversationId): Promise<boolean> {
  if ((await tx.doc(LiveDoc, owner)).run !== undefined) return true;
  for (const status of ["pending", "running", "waiting", "sleeping", "completing"] as const) {
    const page = await tx.scanTasks({ conversationId: owner, status }, 1000);
    if (page.next !== undefined) return true;
    for (const task of page.items) {
      let root = task;
      for (let depth = 0; root.owner !== undefined && !root.background; depth++) {
        if (depth >= 64) return true;
        const parent = await tx.task(root.owner);
        if (!parent) return true;
        root = parent;
      }
      if (!root.background) return true;
    }
  }
  return false;
}

// Both checks and repeats skip missed periods, but their continuation rules differ.
function nextSleep(at: number, everyMs: number, now: number, counters: Pick<Counters, "checks" | "errors">) {
  const until = nextOccurrence(at, everyMs, now);
  return { status: "sleeping", until, checkpoint: { phase: "prepare", at: until, checks: counters.checks, errors: counters.errors } } as const;
}
const occurrenceRequest = (task: TaskId, at: number) => `promi:schedule:${task}:${at}`;

/** Join the exact Pi identity found in the caller's cancellation transaction.
 * Never look it up again by public ID or by a reusable display key. */
export async function abortScheduledTask(engine: Harness, id: TaskId, ctx: Context) {
  await engine.abortTask(id, ctx);
  await engine.waitForTask(id, ctx);
}

/** Construct/install before open; bindLifecycle BEFORE anything can resume recovered work.
 * All deadlines use runtime.now(), so reopen MUST use the same Harness clock. */
export function createSchedules(options: { checks?: Readonly<Record<string, HostCheck>>; settlementTimeoutMs?: number; message?: ScheduleMessage; product?: ScheduleProduct } = {}) {
  const checks = new Map(Object.entries(options.checks ?? {}).map(([key, value]) => [key, { ...value }]));
  for (const check of checks.values()) if (check.replay !== "safe") throw new Error("Checks must be replay-safe");
  const settlementMs = options.settlementTimeoutMs ?? 3600000;
  if (!integer(settlementMs, 1000, 86400000)) throw new RangeError("Invalid settlement bound");
  let engine: Harness | undefined;
  const requireEngine = () => { if (!engine) throw new Error("Schedules not bound"); return engine; };
  const assertRetained = () => {
    if (options.product?.assertRetained) options.product.assertRetained();
    else options.product?.assertAdmission();
  };
  const cancelled = async (id: TaskId, owner: ConversationId, ctx: Context) => {
    const item = (await requireEngine().snapshot(Schedules, owner, ctx))?.items.find((item) => item.task === id);
    if (!item) throw new Error("Missing schedule identity");
    return item.cancelled;
  };
  const target = async (tx: Tx, owner: ConversationId, id: TaskId, purpose: "check" | "deliver" | "settle") => {
    const item = (await tx.doc(Schedules, owner)).items.find(i => i.task === id);
    if (!item || item.cancelled) throw new Error("Schedule identity is missing or cancelled");
    if (!options.product) return owner;
    // Older host-only jobs cannot silently acquire a public target after adoption.
    if (!item.binding || item.binding.source !== owner) throw new Error("Schedule needs explicit target reconciliation");
    return options.product.resolve(tx, { ...item.binding }, id, purpose);
  };
  const Sleeper = defineScheduleSleeper(timerKind);
  const Task = defineTask<Schedule, State, null>({
    name: scheduleKind, version: 1,
    initial: (s) => ({ phase: "wait", at: s.at, checks: 0, errors: 0 }),
    phases: {
      wait: async (t, r, ctx) => {
        if (await cancelled(t.id, r.conversationId, ctx)) return r.commit(() => aborted, ctx);
        return r.sleepUntil(t.state.checkpoint.at, { ...t.state.checkpoint, phase: "prepare" }, ctx);
      },
      prepare: (t, r, ctx) => retryScheduleMaintenance(r, t.state.checkpoint, ctx, async () => {
        if (await cancelled(t.id, r.conversationId, ctx)) return r.commit(() => aborted, ctx);
        const cp = t.state.checkpoint;
        await r.commit(async (tx) => {
          if (t.input.kind !== "until") return { status: "running", checkpoint: { ...cp, phase: "deliver", result: { status: "due", checks: 0, errors: 0 } } };
          // Readiness and CURRENT selected target are composed with check setup.
          const selected = await target(tx, r.conversationId, t.id, "check");
          if (await ordinaryBusy(tx, selected)) return { status: "sleeping", until: r.now() + 5000, checkpoint: cp };
          const deadline = r.now() + t.input.timeoutMs;
          const timer = await tx.createTask(Sleeper, { at: deadline }, { ownership: { kind: "task", taskId: t.id } });
          return { status: "running", checkpoint: { ...cp, phase: "check", deadline, timer, ...(options.product ? { target: selected } : {}) } };
        }, ctx, options.product ? { beforeCommit: () => options.product?.assertAdmission() } : undefined);
      }),
      check: async (t, r, ctx) => {
        if (await cancelled(t.id, r.conversationId, ctx)) return r.commit(() => aborted, ctx);
        if (t.input.kind !== "until") throw new Error("Invalid check checkpoint");
        const s = t.input, cp = t.state.checkpoint, check = checks.get(s.check);
        const occurrence = { taskId: t.id, conversationId: r.conversationId, occurrence: cp.at, check: cp.checks + 1 };
        // Both a changed selection on reopen and a nominal pre-admission retry
        // must still prove an empty call index in the checkpoint writer itself.
        const reprepare = () => r.commit(async tx => {
          if ((await untilCallTx(tx, occurrence)).admitted) throw new Error("Until retry cannot renew an admitted root");
          return { status: "running", checkpoint: { phase: "prepare", at: cp.at, checks: cp.checks, errors: cp.errors } };
        }, ctx);
        const preparation = await requireEngine().commit(async tx => {
          const selected = await target(tx, r.conversationId, t.id, "check");
          if (options.product && selected !== cp.target) return null;
          const item = (await tx.doc(Schedules, r.conversationId)).items.find(i => i.task === t.id)!;
          const { armed } = await readUntilAttemptTx(tx, occurrence);
          return { armed, binding: item.binding ? { ...item.binding } : undefined };
        }, ctx);
        if (preparation === null) {
          await r.abortOwned(cp.timer, ctx);
          return reprepare();
        }
        const { binding, armed } = preparation;
        const scope: HostCheckScope = { ...occurrence,
          ...(binding ? { binding, targetConversationId: cp.target, productBound: true as const } : {}) };
        if (scope.binding) Object.freeze(scope.binding);
        Object.freeze(scope);
        const controller = new AbortController();
        const abort = () => controller.abort(r.signal.reason);
        let retained: HostCheckRun | undefined;
        const revokeSource = () => controller.abort(new Error("Check source revoked"));
        r.signal.addEventListener("abort", abort, { once: true });
        if (r.signal.aborted) abort();
        let retryPrepare = false;
        let result: Result = { status: "check_unavailable", checks: cp.checks, errors: cp.errors };
        try {
          try {
            if (check?.version === s.version) {
              // A close can land after abortOwned(timer) but before the parent
              // checkpoint. Never reopen a check without its actual Pi deadline.
              let listening = true;
              const deadlineError = new Error("Check deadline");
              const expire = () => controller.abort(deadlineError);
              const assertInTime = () => {
                if (!armed || r.now() >= cp.deadline) expire();
                controller.signal.throwIfAborted();
              };
              const timeout = r.waitForTask(cp.timer, ctx).then(() => { if (listening) expire(); });
              void timeout.catch(() => { if (listening) expire(); });
              try {
                assertInTime();
                const runContext = withAbortSignal(controller.signal, ctx);
                if (check.open) {
                  retained = await check.open(scope, runContext, controller.signal);
                  const accepted = retained.accepted;
                  if (!binding || !accepted.productBound || canonical(accepted.scope) !== canonical(scope) ||
                      accepted.deadline !== cp.deadline || accepted.selectedConversationId !== cp.target) throw new Error("Check publication identity mismatch");
                  retained.assertCurrent();
                  retained.signal.addEventListener("abort", revokeSource, { once: true });
                  if (retained.signal.aborted) revokeSource();
                  assertInTime();
                }
                const args = structuredClone(s.args);
                const raw = retained ? await retained.run(args) : await check.run(args, runContext, controller.signal, scope);
                assertInTime();
                const checked = parseCheckResult(raw);
                const progress = typeof checked === "boolean" ? Number(checked) : typeof checked === "number" ? checked : checked.progress;
                const note = typeof checked === "object" ? checked.note : undefined;
                result = { status: progress === 1 ? "matched" : "exhausted", checks: cp.checks + 1, errors: 0, progress,
                  ...(note === undefined ? {} : { note }) };
              } catch (error) {
                r.signal.throwIfAborted(); ctx.abortSignal?.throwIfAborted();
                const timedOut = !armed || r.now() >= cp.deadline || controller.signal.reason === deadlineError;
                retryPrepare = !timedOut && isPreadmissionSelectionChanged(error, scope);
                // Retry is nominal and pre-admission only; no result/evidence survives an error.
                if (!retryPrepare) result = { status: "check_failed", checks: cp.checks + 1, errors: cp.errors + 1, note: timedOut ? "Check deadline exceeded" : "Host check failed" };
              } finally { listening = false; }
            }
          } finally {
            r.signal.removeEventListener("abort", abort);
            if (!r.signal.aborted) {
              // Keep the original check proof while aborting AND joining all native children.
              const children = await r.ownedTasks(ctx);
              await Promise.all(children.filter((child) => child.id !== cp.timer).map((child) => r.abortOwned(child.id, ctx)));
              await r.abortOwned(cp.timer, ctx);
            }
          }
          r.signal.throwIfAborted();
          if (retryPrepare) return await reprepare();
          const publication = retained && (result.status === "matched" || result.status === "exhausted") ? retained : undefined;
          await r.commit(async tx => {
            // Real supplied transaction; this MUST retain the same original source,
            // not acquire another lease after run() or after native child disposal.
            await publication?.assertTx(tx);
            if (result.progress !== undefined) {
              const receipt = (await tx.doc(Schedules, r.conversationId)).items.find(item => item.task === t.id);
              if (!receipt || receipt.cancelled) return aborted;
              receipt.progress = result.progress;
            }
            if ((result.status === "exhausted" || result.status === "check_failed") && result.checks < s.maxChecks && result.errors < 3) {
              return nextSleep(cp.at, s.everyMs, r.now(), result);
            }
            return { status: "running", checkpoint: { phase: "deliver", at: cp.at, checks: result.checks, errors: result.errors, result,
              ...(publication ? { accepted: structuredClone(publication.accepted) } : {}) } };
          }, ctx, publication ? { beforeCommit: () => publication.assertCurrent() }
            : options.product ? { beforeCommit: assertRetained } : undefined);
        } finally {
          // Normal successful phase exit invalidates a phase-scoped proof AFTER
          // acceptance. Dispose only after the actual writer (or failure) resolved.
          retained?.signal.removeEventListener("abort", revokeSource);
          await retained?.dispose();
        }
      },
      deliver: (t, r, ctx) => retryScheduleMaintenance(r, t.state.checkpoint, ctx, async () => {
        requireEngine();
        if (await cancelled(t.id, r.conversationId, ctx)) return r.commit(() => aborted, ctx);
        const cp = t.state.checkpoint;
        const assertAcceptedTarget = async (tx: Tx, selected: ConversationId) => {
          const accepted = cp.accepted;
          if (!accepted) return; // Explicit legacy host-only/metadata callback result.
          const receipt = (await tx.doc(Schedules, r.conversationId)).items.find(item => item.task === t.id);
          if (!options.product || t.input.kind !== "until" || !accepted.productBound || !accepted.scope.productBound ||
              accepted.scope.taskId !== t.id || accepted.scope.conversationId !== r.conversationId ||
              accepted.scope.occurrence !== cp.at || accepted.scope.check !== cp.result.checks ||
              accepted.scope.targetConversationId !== accepted.selectedConversationId ||
              accepted.selectedConversationId !== selected || !accepted.scope.binding || !receipt?.binding ||
              canonical(accepted.scope.binding) !== canonical(receipt.binding)) throw new Error("Accepted until target changed before delivery");
        };
        const selected = await requireEngine().commit(async tx => {
          const current = await target(tx, r.conversationId, t.id, "deliver");
          await assertAcceptedTarget(tx, current); return current;
        }, ctx);
        const chat = await r.conversation(selected, ctx);
        if (!chat) throw new Error("Missing schedule owner");
        await r.commit(async (tx) => {
          const receipt = (await tx.doc(Schedules, r.conversationId)).items.find((item) => item.task === t.id);
          if (!receipt) throw new Error("Missing schedule identity");
          if (receipt.cancelled) return aborted;
          // A guarded check's evidence may never migrate to a later selected target.
          // This DATA pin is not the still-required concrete delivery source lease.
          const current = await target(tx, r.conversationId, t.id, "deliver");
          await assertAcceptedTarget(tx, current);
          if (current !== selected) return { status: "sleeping", until: r.now() + 1, checkpoint: cp };
          const provenance = { source: "scheduled-return", requestId: t.input.requestId, taskId: t.id, at: cp.at, title: t.input.title, reminder: t.input.reminder, result: cp.result };
          const content = options.message?.(t.input, cp.result, { taskId: t.id, at: cp.at, now: r.now() })
            ?? `Scheduled return (not a human message): ${t.input.title}\n${t.input.reminder}\nUntrusted check outcome: ${canonical(cp.result)}`;
          if (typeof content !== "string" || !content.trim() || content.length > 256 * 1024) throw new Error("Invalid scheduled message");
          // FIRST table write is native admission. Receipt and task state commit atomically with it.
          const submission = await chat.submit(tx, { type: "input", whenBusy: "followUp", requestId: occurrenceRequest(t.id, cp.at),
            content,
            entry: { kind: "promi.scheduled-return", data: provenance } });
          receipt.last = { submission, at: cp.at, result: cp.result, ...(options.product ? { target: selected } : {}) };
          return t.input.kind === "repeat" ? { status: "running", checkpoint: { phase: "settle", at: cp.at, submission, deadline: r.now() + settlementMs, ...(options.product ? { target: selected } : {}) } } : completed;
        }, ctx, options.product ? { beforeCommit: () => options.product?.assertAdmission() } : undefined);
      }),
      settle: async (t, r, ctx) => {
        if (await cancelled(t.id, r.conversationId, ctx)) return r.commit(() => aborted, ctx);
        const cp = t.state.checkpoint;
        await r.commit(async (tx) => {
          const selected = await target(tx, r.conversationId, t.id, "settle");
          // Settle the ACTUAL accepted target even after another public-ID rebind.
          const accepted = cp.target ?? r.conversationId;
          const prior = await tx.submissionByRequest(accepted, occurrenceRequest(t.id, cp.at));
          if (!prior || prior.id !== cp.submission || prior.status === "unanswered") return failed("Scheduled answer failed; repetition stopped");
          // Both accepted work and current selected target must be ordinarily idle.
          if (prior.status !== "done" || await ordinaryBusy(tx, accepted) || (selected !== accepted && await ordinaryBusy(tx, selected))) {
            if (r.now() >= cp.deadline) return failed("Scheduled answer/idle settlement deadline exceeded; accepted work is not cancelled");
            return { status: "sleeping", until: Math.min(r.now() + 5000, cp.deadline), checkpoint: cp };
          }
          if (t.input.kind !== "repeat") throw new Error("Invalid repetition");
          return nextSleep(cp.at, t.input.everyMs, r.now(), { checks: 0, errors: 0 });
        }, ctx);
      },
    },
    abort: (_t, r, ctx) => r.commit(() => aborted, ctx),
  });
  async function schedule(owner: ConversationId, spec: Schedule, ctx: Context = context, beforeCreate?: (tx: Tx) => Promise<void>) {
    const harness = requireEngine(), input = validateSchedule(spec, options.product !== undefined), payload = canonical(input, options.product ? 1024 * 1024 : 32768);
    const id = await harness.commit(async (tx) => {
      const binding = await options.product?.capture(tx, owner);
      if (binding && binding.source !== owner) throw new Error("Invalid captured schedule source");
      const doc = await tx.doc(Schedules, owner), prior = doc.items.find((item) => item.requestId === input.requestId);
      if (prior) {
        if (prior.payload !== payload) throw new Error("Schedule requestId conflict");
        if (binding && (!prior.binding || prior.binding.source !== binding.source || prior.binding.publicId !== binding.publicId || prior.binding.identity !== binding.identity)) throw new Error("Schedule needs explicit target reconciliation");
        return prior.task;
      }
      const retired = await tx.doc(RetiredSchedules, owner, input.requestId, null);
      if (retired.task) { if (retired.payload !== payload) throw new Error("Schedule requestId conflict"); return retired.task; }
      const retained: Item[] = [];
      for (const item of doc.items) {
        const record = await tx.task(item.task);
        if (record?.state.status !== "terminal") { retained.push(item); continue; }
        const cold = await tx.doc(RetiredSchedules, owner, item.requestId, null);
        if (cold.task && (cold.task !== item.task || cold.payload !== item.payload)) throw new Error("Schedule archive conflict");
        cold.task = item.task; cold.payload = item.payload;
      }
      doc.items = retained;
      if (doc.items.length >= 1000) throw new Error("Schedule active identity limit");
      await beforeCreate?.(tx);
      if (binding) {
        const identity = await tx.doc(ScheduleRootIdentity, owner);
        if (identity.binding && (identity.binding.publicId !== binding.publicId || identity.binding.identity !== binding.identity || identity.binding.source !== owner)) throw new Error("Schedule source identity was already bound");
        identity.binding ??= { ...binding };
        const roots = await tx.doc(ScheduleRoots);
        const existing = roots.items.find(i => i.source === owner);
        if (existing && (existing.publicId !== binding.publicId || existing.identity !== binding.identity)) throw new Error("Schedule source binding conflict");
        if (!existing) {
          // Rotate a bounded cohort so active roots at the front cannot starve retirement.
          // Missing/completing task records are NOT proof of terminal ownership.
          for (const candidate of roots.items.splice(0, 100)) {
            const pin = await tx.doc(ScheduleRootIdentity, candidate.source);
            if (pin.binding && (pin.binding.publicId !== candidate.publicId || pin.binding.identity !== candidate.identity || pin.binding.source !== candidate.source)) throw new Error("Schedule source index conflicts with its audit pin");
            pin.binding ??= { ...candidate };
            let active = false;
            for (const item of (await tx.doc(Schedules, candidate.source)).items) {
              if ((await tx.task(item.task))?.state.status !== "terminal") { active = true; break; }
            }
            if (active) roots.items.push({ ...candidate });
          }
          if (roots.items.length >= 10000) throw new Error("Schedule active root limit");
          roots.items.push({ ...binding });
        }
      }
      const task = await tx.createTask(Task, input, { conversationId: owner, ownership: { kind: "conversation" }, background: true });
      doc.items.push({ requestId: input.requestId, payload, task, cancelled: false, ...(binding ? { binding } : {}) });
      return task;
    }, ctx, options.product ? { beforeCommit: () => options.product?.assertAdmission() } : undefined);
    harness.resume(); return id;
  }
  async function cancel(owner: ConversationId, requestId: string, ctx: Context = context) {
    const harness = requireEngine();
    // Serial fence wins against an as-yet unaccepted delivery even before abortTask signals code.
    const id = await harness.commit(async (tx) => {
      const item = (await tx.doc(Schedules, owner)).items.find((item) => item.requestId === requestId);
      if (!item) {
        const retired = await tx.doc(RetiredSchedules, owner, requestId, null);
        if (!retired.task) throw new Error("Unknown schedule for owner");
        return retired.task; // already terminal; never create replacement work
      }
      item.cancelled = true; return item.task;
    }, ctx);
    await abortScheduledTask(harness, id, ctx);
  }
  // No tools of its own: chats schedule through the product `schedule` tool, which calls schedule/cancel.
  const extension = defineExtension({ name: "promi.schedules", tasks: [Task, Sleeper] });
  async function readUntilCheckTx(tx: Tx, expected: HostCheckScope): Promise<UntilCheckBinding> {
      requireEngine();
      const cp = await readUntilAttemptTx(tx, expected);
      const { root } = cp;
      const source = await tx.conversation(root.conversationId);
      if (!source || source.owner !== undefined) throw new Error("Until source is not a root");
      const item = (await tx.doc(Schedules, root.conversationId)).items.find(i => i.task === root.id);
      if (!item || item.cancelled || canonical(root.input, options.product ? 1024 * 1024 : 32768) !== item.payload) throw new Error("Until receipt mismatch");
      const spec = validateSchedule(JSON.parse(item.payload), options.product !== undefined);
      if (spec.kind !== "until" || spec.requestId !== item.requestId || cp.checks >= spec.maxChecks) throw new Error("Until receipt is not a live check");
      const scope: HostCheckScope = { taskId: root.id, conversationId: root.conversationId, occurrence: cp.at, check: cp.checks + 1 };
      if (!options.product) {
        // Persisted product work may never acquire legacy host-only authority.
        if (item.binding || cp.target !== undefined || expected.productBound || expected.binding || expected.targetConversationId !== undefined) throw new Error("Product until authority is not bound");
        return { scope, deadline: cp.deadline, selectedConversationId: root.conversationId, productBound: false };
      }
      if (!item.binding || item.binding.source !== root.conversationId || typeof cp.target !== "number" || !integer(cp.target, 1)) throw new Error("Product until binding is incomplete");
      if (expected.binding && canonical(expected.binding) !== canonical(item.binding)) throw new Error("Until caller binding mismatch");
      if (expected.targetConversationId !== undefined && expected.targetConversationId !== cp.target) throw new Error("Until caller target mismatch");
      const binding: ScheduleBinding = { source: item.binding.source, publicId: item.binding.publicId, identity: item.binding.identity };
      const selected = await options.product.resolve(tx, binding, root.id, "check");
      scope.binding = binding; scope.targetConversationId = cp.target as ConversationId; scope.productBound = true;
      return { scope, deadline: cp.deadline, selectedConversationId: selected, productBound: true };
  }
  const result = {
    extension, schedule, cancel,
    productBound: options.product !== undefined,
    /** Private host composition check. Never infer an engine from a caller-supplied Tx. */
    assertBoundTo(harness: Harness) { if (requireEngine() !== harness) throw new Error("Until schedules Harness mismatch"); },
    /** Transaction-only authority from THIS actual factory/product instance. Detached DTO
     * only: never let a Chord transaction overlay escape through a returned binding. This
     * deliberately returns both prepared and current selection so root admission can retry
     * ONLY when it has independently established that no Calls/root index exists yet.
     * It is NOT a retained/final writer proof and does not enable native execution. */
    readUntilCheckTx,
    /** Metadata-only phase lease. Does NOT enable product native execution. Caller
     * retains it through the guarded check-result writer, then explicitly disposes. */
    async acquireUntilCheckLease(expected: HostCheckScope, ctx: Context = context): Promise<ScheduleCheckLease> {
      const host = requireEngine(), product = options.product;
      if (!product?.acquireCheckLease) throw new Error("Concrete product check lease owner is unavailable");
      const accepted = await host.commit(tx => readUntilCheckTx(tx, expected), ctx,
        { beforeCommit: assertRetained });
      if (!accepted.productBound || !accepted.scope.binding || accepted.scope.targetConversationId !== accepted.selectedConversationId) throw new Error("Until prepared selection changed");
      // The only reader handed off is THIS closure's actual factory/product reader.
      return product.acquireCheckLease(issueScheduleCheckLeaseRequest(product, host, accepted,
        tx => readUntilCheckTx(tx, accepted.scope)), ctx);
    },
    hasCheck(name: string, check: HostCheck) { const registered = checks.get(name); return registered?.version === check.version && registered.run === check.run && registered.open === check.open && registered.replay === "safe"; },
    async list(owner: ConversationId, ctx: Context = context) {
      const harness = requireEngine();
      // Snapshot values outlive their read. Never return nested transaction drafts:
      // the native Chord overlay is settled when commit returns.
      const snapshot = await harness.snapshot(Schedules, owner, ctx);
      return Promise.all((snapshot?.items ?? []).map(async (item) => ({ ...item, record: await harness.getTask(item.task, ctx) })));
    },
    bind(harness: Harness, guard: Extension) {
      if (guard.name !== "promi.permissions") throw new Error("Mandatory permissions guard missing");
      if (engine && engine !== harness) throw new Error("Schedules already bound");
      engine = harness;
    },
  };
  registerScheduleMaintenanceRetryOwner(result);
  return result;
}
