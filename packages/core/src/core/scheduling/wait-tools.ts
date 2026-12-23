import { createHash } from "node:crypto";
import { z } from "zod";
import { SubagentChildren, readSubagentRecord } from "../system/subagents/subagents.js";
import { validateSchedule, isProductUntilReady, type createUntilCodemode, type createSchedules, type HostCheck, type Schedule } from "@promi/runtime";
import { context, abortScheduledTask, defineDoc, defineExtension, defineScheduleSleeper, defineTool, hook, ToolTask, schema as s,
  type ConversationId, type Harness, type JsonValue, type TaskId, type ToolExecutionApi, type Tx } from "@promi/runtime/native";
import type { NativeScheduleView } from "./schedule-view.js";

type Ctx = Parameters<ToolExecutionApi["agent"]>[0];
const bg = context.BACKGROUND_CONTEXT;
const period = s.int({ minimum: 300, maximum: 31536000 });
const title = s.str({ minLength: 1, maxLength: 120, pattern: "\\S" });
// Same compatibility field bounds; the product schedule envelope is capped at 1 MiB.
const reminder = s.str({ minLength: 1, maxLength: 60000, pattern: "\\S" });
/** Blocking only: the turn pauses until time passes or subagents finish. */
const waitParameters = s.union([
  s.obj({ kind: s.lit("seconds"), seconds: s.int({ minimum: 1, maximum: 86400 }) }),
  s.obj({ kind: s.lit("subagents"), ids: s.opt(s.arr(s.str({ minLength: 1, maxLength: 100 }), { minItems: 1, maxItems: 64, uniqueItems: true })), mode: s.opt(s.oneOf(["all", "any"])) }),
]);
/** Non-blocking: the turn ends and this chat comes back later with the reminder. */
const scheduleParameters = s.union([
  s.obj({ kind: s.lit("after"), title, reminder, seconds: s.int({ minimum: 1, maximum: 31536000 }), every_seconds: s.opt(period) }),
  s.obj({ kind: s.lit("at"), title, reminder, time: s.str({ minLength: 1, maxLength: 64, description: "ISO time with an explicit timezone, within the next 365 days." }), every_seconds: s.opt(period) }),
  s.obj({ kind: s.lit("until"), title, reminder, code: s.str({ minLength: 1, maxLength: 60000 }), every_seconds: period, max_checks: s.int({ minimum: 1, maximum: 1000 }) }),
  s.obj({ kind: s.lit("list") }),
  s.obj({ kind: s.lit("cancel"), id: s.str({ minLength: 1, maxLength: 256 }) }),
]);
/** No implementation here: install only the actual restricted machine evaluator from
 * native-until-machine-v2. The SAME evaluator must be registered in createSchedules.checks.
 * Args are data-only; no grant, private model scope, credentials or tool closures. */
export interface NativeUntilAdmission {
  name: string;
  evaluator: HostCheck;
  /** Genuine factory owner, not registration/evaluator-shaped readiness. */
  owner?: ReturnType<typeof createUntilCodemode>;
  arguments(code: string): JsonValue;
  /** Code validation + source/current policy only, no tools/model/auth/side effects.
   * Runs on schedule creation's native commit before its first table write. */
  preflight(tx: Tx, input: { taskId: TaskId; conversationId: ConversationId; code: string }): Promise<void>;
}
export interface NativeWaitOptions {
  schedules: ReturnType<typeof createSchedules>;
  view: NativeScheduleView;
  /** Actual product source/enablement/permission guard. No ID supplied by tool arguments.
   * Revalidate task, current Directory, product readiness and caller source on every call. */
  authorize(api: ToolExecutionApi, ctx: Ctx): Promise<{ publicId: string; assertCurrent(): void }>;
  until?: NativeUntilAdmission;
  approveUntil?(input: { code: string; publicId: string; api: ToolExecutionApi; ctx: Ctx; assertCurrent(): void }): Promise<readonly string[]>;
}
const Sleeper = defineScheduleSleeper("promi.compat-wait-sleep");
const Call = defineDoc<{ startedAt?: number; sleeper?: TaskId<null> }>({
  kind: "promi.compat-wait-call", version: 1, scope: "task", initial: () => ({}), checkpointWhen: () => true,
});
/** Cancellation discovery only; task records remain authoritative. Never owns children. */
const Blocking = defineDoc<{ items: { task: TaskId; kind: "seconds" | "subagents" }[] }>({
  kind: "promi.compat-blocking-waits", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ items: [] }), checkpointWhen: () => true,
});
const json = (details: JsonValue) => ({ output: [{ type: "text" as const, text: JSON.stringify(details) }], details });

const untilApprovalSchema = z.object({
  code: z.string().min(1).max(60000),
  hosts: z.array(z.string().max(253)).max(16),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
function untilFingerprint(code: string, hosts: readonly string[]) {
  return createHash("sha256").update(JSON.stringify({ code, hosts })).digest("hex");
}
export function approvedUntilSource(input: unknown) {
  const approval = untilApprovalSchema.parse(input);
  if (approval.fingerprint !== untilFingerprint(approval.code, approval.hosts)) throw new Error("Check code changed. Request approval again.");
  return approval;
}

export function createNativeWaitTools(options: NativeWaitOptions) {
  const untilAvailable = () => !!options.until && options.until.owner?.check === options.until.evaluator
    && options.schedules.hasCheck(options.until.name, options.until.evaluator)
    && isProductUntilReady(options.until.owner, options.schedules);
  async function authorized(api: ToolExecutionApi, ctx: Ctx) {
    const source = await options.authorize(api, ctx); source.assertCurrent();
    if (!options.schedules.productBound) throw new Error("Product schedule binding is not installed");
    return source;
  }
  const extension = defineExtension({ name: "promi.wait-compat", tasks: [Sleeper], hooks: [hook(ToolTask, {
    afterTool(call, result) {
      // Native abort remains an error/aborted task, never a completed wait. Preserve the
      // useful compatibility JSON even on Stop or human-message interruption.
      if (call.name !== "wait" || !["seconds", "subagents"].includes(String(call.arguments.kind)) ||
          !result.diagnostics?.some(d => d.code === "aborted")) return;
      const details = { kind: String(call.arguments.kind), cancelled: true };
      return { ...result, ...json(details) };
    },
  })], tools: [
    defineTool({ name: "schedule", description: "Bring this chat back later without blocking: after a delay, at a time, or when an approved observation reaches 1 (until). List or cancel pending returns. Until uses codemode with read-only tools and literal observation-only tools.bash({command}). Supported Bash forms include test -f PATH, ls PATH, grep -Fq TEXT PATH, git status, git log, and curl HTTPS_URL to a previously used host. Return progress from 0 to 1, a boolean, or {progress, note?}. The exact code needs approval once. Checks run without a model at least 300 seconds apart, up to max_checks.",
      replay: "safe", executionMode: "sequential", parameters: scheduleParameters,
      async execute(args, api, ctx) {
        const source = await authorized(api, ctx);
        if (args.kind === "cancel") { const result = await options.view.cancel(source.publicId, args.id); source.assertCurrent(); return json({ ...result, kind: "cancel" }); }
        if (args.kind === "list") {
          await options.view.refresh(); source.assertCurrent();
          const waits = options.view.list(source.publicId).waits.map(wait => ({ ...wait,
            nextAt: new Date(wait.dueAt).toISOString(),
            ...(wait.intervalMs === undefined ? {} : { everySeconds: wait.intervalMs / 1000 }),
            ...(wait.poll === undefined ? {} : { kind: "until" }),
          }));
          return json({ kind: "list", scheduled: waits });
        }
        const until = args.kind === "until" ? options.until : undefined;
        if (args.kind === "until" && (!until || !untilAvailable())) return json({ kind: "until", unavailable: true });
        let saved = await api.memo("schedule", ctx);
        if (saved === undefined) {
          // Memoize the absolute deadline, not a delay to recompute on restart.
          const common = { requestId: `wait:${api.taskId}`, title: args.title, reminder: args.reminder };
          let candidate: Schedule;
          if (args.kind === "until") {
            if (!until || !options.approveUntil) throw new Error("Restricted checks unavailable");
            until.arguments(args.code);
            const hosts = [...await options.approveUntil({ code: args.code, publicId: source.publicId, api, ctx, assertCurrent: source.assertCurrent })];
            source.assertCurrent();
            const approval = { code: args.code, hosts, fingerprint: untilFingerprint(args.code, hosts) };
            // Approval can take longer than a period. Start the first check's
            // interval only after approval and revalidation of the source.
            const everyMs = args.every_seconds * 1000;
            candidate = { ...common, at: api.now() + everyMs, kind: "until", everyMs, check: until.name, version: until.evaluator.version,
              args: approval, maxChecks: args.max_checks, timeoutMs: 15000 };
          } else {
            const now = api.now();
            let at: number;
            if (args.kind === "after") at = now + args.seconds * 1000;
            else {
              if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(args.time)) throw new Error("time needs an explicit timezone");
              at = Date.parse(args.time);
              if (!Number.isSafeInteger(at) || at <= now || at - now > 31536000000) throw new Error("time must be within the next 365 days");
            }
            candidate = args.every_seconds === undefined ? { ...common, at, kind: "once" } : { ...common, at, kind: "repeat", everyMs: args.every_seconds * 1000 };
          }
          validateSchedule(candidate, true); // same exact product envelope validation before memo/admission
          saved = await api.memo("schedule", JSON.stringify(candidate), ctx);
        }
        if (typeof saved !== "string") throw new Error("Invalid native schedule intent memo");
        const spec = validateSchedule(JSON.parse(saved), true);
        const task = await options.schedules.schedule(api.conversationId, spec, ctx, async tx => {
          source.assertCurrent();
          const caller = await tx.task(api.taskId);
          if (!caller || caller.conversationId !== api.conversationId || caller.abortRequested || caller.state.status === "terminal" || caller.state.status === "completing") throw new Error("Schedule caller expired");
          if (args.kind === "until") {
            if (!until || !untilAvailable() || spec.kind !== "until" || approvedUntilSource(spec.args).code !== args.code) throw new Error("Approved check source changed");
            await until.preflight(tx, { taskId: api.taskId, conversationId: api.conversationId, code: args.code });
          }
        });
        source.assertCurrent();
        const id = `deferred:${task}`;
        return json({ kind: args.kind, id, title: spec.title, scheduledFor: new Date(spec.at).toISOString(),
          ...(spec.kind === "once" ? {} : { everySeconds: spec.everyMs / 1000 }),
          ...(spec.kind === "until" ? { poll: { checkCount: 0, maxChecks: spec.maxChecks } } : {}),
          cancel: { tool: "schedule", arguments: { kind: "cancel", id } } });
      },
    }),
    defineTool({ name: "wait", description: "Block this turn: wait real seconds, or until all/any of the given (default: all active) subagents finish, without polling. A message the user steers into this reply interrupts the wait (one queued for after the reply does not); interrupting does not stop subagents, and finishing does not collect their results (use subagents result). To come back later without blocking, use schedule. For a condition, schedule an approved observation with until.",
      replay: "safe", parameters: waitParameters,
      async execute(args, api, ctx) {
        const source = await authorized(api, ctx);
        if (args.kind === "subagents" && !api.registry.extension("promi.subagents")) return json({ kind: "subagents", unavailable: true });
        const startedAt = await api.commit(async tx => {
          source.assertCurrent();
          const state = await tx.doc(Call, api.taskId), waits = await tx.doc(Blocking, api.conversationId);
          // Remove only settled rows; never discard a still-running interruption target.
          const retained: typeof waits.items = [];
          for (const item of waits.items) {
            const record = await tx.task(item.task);
            if (record && record.state.status !== "terminal") retained.push({ ...item });
          }
          if (!retained.some(i => i.task === api.taskId)) {
            if (retained.length >= 1000) throw new Error("Blocking wait active retention limit");
            retained.push({ task: api.taskId, kind: args.kind });
          }
          waits.items = retained;
          state.startedAt ??= api.now(); return state.startedAt;
        }, ctx);
        if (args.kind === "seconds") {
          const sleeper = await api.commit(async tx => {
            const state = await tx.doc(Call, api.taskId);
            if (state.sleeper !== undefined) return state.sleeper;
            const id = await tx.createTask(Sleeper, { at: startedAt + args.seconds * 1000 }, { ownership: { kind: "task", taskId: api.taskId } });
            state.sleeper = id; return id;
          }, ctx);
          const settled = await api.waitForTask(sleeper, ctx);
          const endedAt = api.now();
          return json({ kind: "seconds", startedAt, endedAt, elapsedSeconds: Math.max(0, Math.round((endedAt - startedAt) / 1000)), cancelled: settled.state.outcome.status !== "completed" });
        }
        const mode = args.mode ?? "all";
        // Snapshot the selected IDs once. Never consume results, launch or cancel children.
        let selection = await api.memo("subagents", ctx);
        if (selection === undefined) {
          const active: string[] = [];
          for (const child of (await api.snapshot(SubagentChildren, api.conversationId, ctx))?.items ?? []) {
            const anchor = await api.getTask(child.anchor, ctx);
            if (anchor && anchor.state.status !== "terminal") active.push(child.id);
          }
          selection = await api.memo("subagents", args.ids ?? active, ctx);
        }
        if (!Array.isArray(selection) || selection.some(i => typeof i !== "string")) throw new Error("Invalid subagent wait memo");
        const ids = selection.filter((i): i is string => typeof i === "string");
        const children = await Promise.all(ids.map(id => readSubagentRecord(api, api.conversationId, id, ctx)));
        const missing = ids.filter((_id, index) => children[index] === undefined);
        if (missing.length) return json({ kind: "subagents", mode, missing });
        const selected = children.filter((child): child is NonNullable<typeof child> => child !== undefined);
        const statuses = async () => Object.fromEntries(await Promise.all(selected.map(async c => {
          const task = await api.getTask(c.anchor, ctx);
          return [c.id, !task ? "missing" : task.state.status === "terminal" ? task.state.outcome.status : task.state.status === "pending" ? "queued" : "running"];
        })));
        if (selected.length) {
          const pending = selected.map(c => api.waitForTask(c.anchor, ctx));
          if (mode === "any") await Promise.race(pending); else await Promise.all(pending);
        }
        source.assertCurrent();
        const endedAt = api.now();
        return json({ kind: "subagents", mode, ids, statuses: await statuses(), startedAt, endedAt,
          elapsedSeconds: Math.max(0, Math.round((endedAt - startedAt) / 1000)), cancelled: false,
          resultsConsumed: false });
      },
    }),
  ] });
  return { extension, untilAvailable };
}

/** Called AFTER accepting a human message. Cancels only the blocking tool call and its
 * native sleeper; native subagent anchors remain independently owned. No host timer. */
export async function interruptNativeWaits(engine: Harness, conversation: ConversationId) {
  const ids = await engine.commit(async tx => {
    const result: TaskId[] = [];
    for (const item of (await tx.doc(Blocking, conversation)).items) {
      const task = await tx.task(item.task);
      if (task && task.conversationId === conversation && task.kind === "pi.tool" && task.state.status !== "terminal") result.push(item.task);
    }
    return result;
  }, bg);
  for (const id of ids) await abortScheduledTask(engine, id, bg);
}
