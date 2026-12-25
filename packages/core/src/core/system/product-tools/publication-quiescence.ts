import { conversationExecution, canonicalSchedule, Schedules, validateSchedule, type PromiRuntime, type createSchedules } from "@promi/runtime";
import { context, InboxDoc, LiveDoc, type ConversationId } from "@promi/runtime/native";
import type { NativeScheduleMaintenance } from "../../scheduling/schedule-maintenance.js";
import type { NativeUntilTaskAuthority } from "../../scheduling/until-task-authority.js";
import type { NativePermissionJudgeOwner } from "../../security/permission-judge-owner.js";
import type { NativeNotifications } from "./notifications.js";
import type { LifecycleGate } from "../../lifecycle/gate.js";

const bg = context.BACKGROUND_CONTEXT;

export interface PublicationBlocker {
  readonly task?: number;
  readonly conversationId?: ConversationId;
  readonly kind?: string;
  readonly reason: string;
}

/** Conversations with unsettled submissions that can still run or own model/provider state.
 * Queued user drafts or passive host writes left in `pi.inbox` on an idle
 * conversation (for example after Stop, failure, or an interrupted update)
 * stay dormant until a future admitted submit and must not block publication
 * or supervisor drain. */
export async function activeNativeSubmissionConversations(
  engine: PromiRuntime["engine"],
  inspection: Awaited<ReturnType<PromiRuntime["engine"]["inspect"]>>,
): Promise<ConversationId[]> {
  if (!inspection.submissions.length) return [];
  const active = new Set<ConversationId>();
  const byConversation = new Map<ConversationId, Array<(typeof inspection.submissions)[number]>>();
  for (const submission of inspection.submissions) {
    if (submission.status !== "queued") {
      active.add(submission.conversationId);
      continue;
    }
    const list = byConversation.get(submission.conversationId);
    if (list) list.push(submission);
    else byConversation.set(submission.conversationId, [submission]);
  }
  for (const [conversationId, submissions] of byConversation) {
    if (active.has(conversationId)) continue;
    const [live, inbox] = await Promise.all([
      engine.snapshot(LiveDoc, conversationId, bg),
      engine.snapshot(InboxDoc, conversationId, bg),
    ]);
    if (conversationExecution(live).taskIds.length) { active.add(conversationId); continue; }
    const items = inbox?.items ?? [];
    for (const submission of submissions) {
      const item = items.find(entry => entry.id === submission.id);
      if (!item) { active.add(conversationId); break; }
      if (submission.type === "input") {
        if (item.mode !== "steer" && item.mode !== "followUp") { active.add(conversationId); break; }
      } else if (submission.type === "write") {
        if (item.mode !== "write" || item.modelOperation !== undefined || item.entry.kind === "pi.compaction") { active.add(conversationId); break; }
      } else {
        active.add(conversationId); break;
      }
    }
  }
  return [...active];
}

export async function hasActiveNativeSubmissions(
  engine: PromiRuntime["engine"],
  inspection: Awaited<ReturnType<PromiRuntime["engine"]["inspect"]>>,
): Promise<boolean> {
  return (await activeNativeSubmissionConversations(engine, inspection)).length > 0;
}
interface NativeInspectionOptions {
  runtime: PromiRuntime;
  schedules: ReturnType<typeof createSchedules>;
  notifications?: Pick<NativeNotifications, "extension">;
  until?: NativeUntilTaskAuthority;
  judges?: NativePermissionJudgeOwner;
  lifecycle?: LifecycleGate;
  maintenance?: NativeScheduleMaintenance;
}

/** Passive shared publication diagnostic, NOT a barrier, pause lease, authority
 * grant or assertion that a nonempty graph is empty. LifecycleGate owns admission.
 * Never awaits global waitForIdle (a tomorrow sleep is not an active callback).
 * TaskInspection.state, rather than record.state alone, identifies a phase whose
 * persisted sleep has landed but whose finally/private disposal is still running. */
export async function inspectNativePublicationQuiescence(o: NativeInspectionOptions) {
  if (o.maintenance) { o.maintenance.assertBoundTo(o.schedules); o.maintenance.assertHeld(); }
  const installed = o.runtime.captureHostRegistration(o.schedules.extension.name, o.schedules.extension);
  installed.assertCurrent();
  const notificationsInstalled = o.notifications ? o.runtime.captureHostRegistration(o.notifications.extension.name, o.notifications.extension) : undefined;
  notificationsInstalled?.assertCurrent();
  const inspection = await o.runtime.engine.inspect(bg);
  const blockers: PublicationBlocker[] = [];
  const parked: Array<{ task: number; until: number; definition: string; version: number }> = [];
  if (inspection.scheduling === "closing") blockers.push({ reason: "native-close-in-progress" });
  if (o.runtime.activePermissionAttempts) blockers.push({ reason: "native-permission-attempts" });
  if (o.lifecycle?.snapshot().active) blockers.push({ reason: "product-admission-or-owned-background-callbacks" });
  if (o.judges && (o.judges.active.callers || o.judges.active.judges)) blockers.push({ reason: "original-judge-or-caller-sources" });
  const retained = o.until?.retainedCounts();
  if (retained && Object.values(retained).some(count => count !== 0)) blockers.push({ reason: "until-original-source-or-disposal-still-active" });
  for (const conversationId of await activeNativeSubmissionConversations(o.runtime.engine, inspection)) {
    blockers.push({ conversationId, reason: "native-submissions-retained" });
  }
  const definition = o.schedules.extension.tasks?.find(task => task.definition.name === "promi.scheduled-return");
  const reviewDefinition = o.notifications?.extension.tasks?.find(task => task.definition.name === "promi.notification-review");
  for (const item of inspection.tasks) {
    const record = item.record, cp = record.state.checkpoint;
    if (reviewDefinition && record.kind === reviewDefinition.definition.name) {
      const paused = o.maintenance !== undefined || (o.lifecycle !== undefined && !o.lifecycle.accepting);
      if (record.version !== reviewDefinition.definition.version || record.owner !== undefined || !record.background || record.abortRequested ||
          (record.modelOperation !== undefined && (record.modelOperation.used !== false || record.modelOperation.accepted !== undefined)) ||
          item.state.kind !== "sleeping" || record.state.status !== "sleeping" || !Number.isSafeInteger(record.state.until) ||
          (!paused && record.state.until <= Date.now()) ||
          !cp || typeof cp !== "object" || Array.isArray(cp) || cp.phase !== "review" || Object.keys(cp).length !== 1) {
        blockers.push({ task: record.id, conversationId: record.conversationId, kind: record.kind, reason: "active-callback-unknown-task-or-nonmetadata-phase" }); continue;
      }
      parked.push({ task: record.id, until: record.state.until, definition: record.kind, version: record.version });
      continue;
    }
    if (!definition || !o.schedules.productBound || record.kind !== definition.definition.name || record.version !== definition.definition.version ||
        record.owner !== undefined || !record.background || record.abortRequested ||
        // The actual SDK begins every auxiliary phase with an unused marker.
        // Presence is NOT model/private use; used or accepted work still drains.
        (record.modelOperation !== undefined && (record.modelOperation.used !== false || record.modelOperation.accepted !== undefined)) ||
        item.state.kind !== "sleeping" || record.state.status !== "sleeping" || !Number.isSafeInteger(record.state.until) ||
        record.state.until <= Date.now() || !cp || typeof cp !== "object" || Array.isArray(cp) || (cp.phase !== "prepare" && !(o.maintenance && cp.phase === "deliver")) ||
        typeof cp.at !== "number" || !Number.isSafeInteger(cp.at) || cp.at > record.state.until ||
        typeof cp.checks !== "number" || !Number.isSafeInteger(cp.checks) || cp.checks < 0 ||
        typeof cp.errors !== "number" || !Number.isSafeInteger(cp.errors) || cp.errors < 0) {
      blockers.push({ task: record.id, conversationId: record.conversationId, kind: record.kind, reason: "active-callback-unknown-task-or-nonmetadata-phase" }); continue;
    }
    try {
      validateSchedule(record.input, true);
      const accepted = await o.runtime.engine.commit(async tx => {
        const live = await tx.task(record.id);
        if (!live || live.abortRequested || canonicalSchedule(live, 2 * 1024 * 1024) !== canonicalSchedule(record, 2 * 1024 * 1024)) return false;
        const receipt = (await tx.doc(Schedules, record.conversationId)).items.find(row => row.task === record.id);
        return !!receipt && !receipt.cancelled && receipt.binding?.source === record.conversationId &&
          receipt.payload === canonicalSchedule(record.input, 1024 * 1024);
      }, bg);
      if (!accepted) throw new Error("Metadata identity changed");
      parked.push({ task: record.id, until: record.state.until, definition: record.kind, version: record.version });
    } catch { blockers.push({ task: record.id, conversationId: record.conversationId, kind: record.kind, reason: "sleeping-schedule-receipt-not-current" }); }
  }
  installed.assertCurrent();
  notificationsInstalled?.assertCurrent();
  return Object.freeze({
    /** Candidate only. A real held admission barrier and source/writer guards
     * remain mandatory even for an empty candidate. */
    kind: blockers.length ? "work-must-drain" as const : parked.length ?
      (o.maintenance ? "sleeping-metadata-candidate" as const : "scheduler-maintenance-fence-required" as const) : "empty-candidate" as const,
    blockers: Object.freeze(blockers), parked: Object.freeze(parked),
    nextDueAt: parked.length ? Math.min(...parked.map(task => task.until)) : undefined,
    // Without the bound actual factory's nominal metadata retry fence, due
    // prepare/deliver can fault on maintenance. This report alone is never a grant.
  });
}

/** A submitted turn outlives its product admission lease. During supervisor drain,
 * inspect the same durable tasks and parked schedules used by plugin publication. */
export function createNativeSupervisorDrain({ lifecycle, maintenance, ...sources }: NativeInspectionOptions & { lifecycle: LifecycleGate }) {
  let releaseScheduleFence: (() => void) | undefined;
  let pausedBySupervisor = false;
  const release = () => {
    pausedBySupervisor = false;
    releaseScheduleFence?.();
    releaseScheduleFence = undefined;
  };
  return {
    release,
    assertPaused() {
      if (!pausedBySupervisor || lifecycle.accepting) throw new Error("Update drain is not active");
    },
    async state(paused?: boolean) {
      if (paused !== undefined) {
        lifecycle.setPaused(paused);
        if (paused && maintenance && !releaseScheduleFence) {
          const lease = lifecycle.pauseMaintenance();
          try {
            const pin = maintenance.hold(lease);
            releaseScheduleFence = () => { pin.release(); lease.release(); };
          } catch (error) { lease.release(); throw error; }
        }
        if (paused) pausedBySupervisor = true;
        else release();
      }
      // An admission still in flight can commit native work during inspection.
      // Wait for it first. The supervisor polls again under the same closed gate.
      const admission = lifecycle.snapshot();
      if (admission.active) return { ...admission, blockers: lifecycle.blockers() };
      const report = await inspectNativePublicationQuiescence({ ...sources, maintenance: releaseScheduleFence ? maintenance : undefined });
      const current = lifecycle.snapshot();
      // Durable tasks have no product lease start time. The wire supports an
      // aggregate count when we cannot report the age of every blocker.
      return { ...current, active: current.active + report.blockers.length,
        blockers: report.blockers.length ? [] : lifecycle.blockers() };
    },
  };
}
