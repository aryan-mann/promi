import { AsyncResource } from "node:async_hooks";
import { canonicalSchedule as canonical, ConversationDirectory, Schedules, validateSchedule, ScheduleRoots,
  type ScheduleBinding, type ScheduleProduct, type createSchedules } from "@promi/runtime";
import { abortScheduledTask, context, type ConversationId, type Harness, type Tx, type TaskId, type JsonValue } from "@promi/runtime/native";
import { deferredWaitListResponseSchema, type DeferredWaitSummary, type DeferredWaitCancelResult,
  type DeferredWaitListResponse, type ScheduledDeferredWait } from "@promi/protocol";
import { ProductChat, ready, rowIdentity } from "../system/product-tools/state.js";
import { acquireNativeScheduleLease, type NativeScheduleSourceOwners } from "./schedule-lease.js";

const bg = context.BACKGROUND_CONTEXT;
type Row = { id: string; kind: string; createdAt: number; archived?: boolean };
export interface NativeScheduleHost {
  /** Required for concrete check leases, not for existing standalone admission.
   * Owners and epochs must use the SAME actual product DB, never native.sqlite. */
  sourceOwners?: NativeScheduleSourceOwners;
  row(publicId: string): Row | undefined;
  assertAdmission(): void;
  assertRetained?(): void;
  /** Passive selection/availability check, not model/auth acquisition. */
  assertModel(tx: Tx, selected: ConversationId, publicId: string): Promise<void>;
}

type Receipt = ReturnType<typeof Schedules.definition.initial>["items"][number];
type Task = NonNullable<Awaited<ReturnType<Tx["task"]>>>;

function ownsReceipt(root: ScheduleBinding, item: Receipt) {
  return item.binding?.source === root.source && item.binding.publicId === root.publicId && item.binding.identity === root.identity;
}

// Shared immutable identity, not a grant. Projection can skip a mismatched
// record; delivery and cancellation must fail closed before touching it.
function matchesTask(root: ScheduleBinding, item: Receipt, task: Task | undefined): task is Task {
  return !!task && task.id === item.task && task.conversationId === root.source && task.owner === undefined &&
    task.background && task.kind === "promi.scheduled-return" && object(task.input)?.requestId === item.requestId &&
    canonical(task.input, 1024 * 1024) === item.payload;
}
function finished(task: Task) {
  return task.state.status === "terminal" || task.state.status === "completing";
}
function includesSource(selected: ConversationId, archives: readonly ConversationId[], source: ConversationId) {
  return selected === source || archives.includes(source);
}

/** Schedule-only authority. In particular it never changes publicIdentity() or makes an
 * archived conversation a valid source for ordinary tools, approvals or model work. */
export function nativeScheduleProduct(host: NativeScheduleHost): ScheduleProduct {
  const assertRetained = () => { if (host.assertRetained) host.assertRetained(); else host.assertAdmission(); };
  const isArchived = (publicId: string, row: Row | undefined) =>
    !row || row.archived === true || host.sourceOwners?.store.projectForChat(publicId)?.project.archived === true;
  const product: ScheduleProduct = {
    acquireCheckLease: (request, ctx) => acquireNativeScheduleLease(host, product, request, ctx),
    assertAdmission: () => host.assertAdmission(),
    assertRetained,
    async capture(tx, source) {
      host.assertAdmission();
      const mapping = (await tx.doc(ConversationDirectory)).chats.find(c => c.id === source);
      const record = await tx.conversation(source);
      const row = mapping && host.row(mapping.publicId);
      if (!mapping || !row || isArchived(mapping.publicId, row) || !record || record.owner) throw new Error("Only a selected product root can own a schedule");
      const identity = rowIdentity(row);
      await ready(tx, source, mapping.publicId, identity);
      return { publicId: mapping.publicId, identity, source };
    },
    async resolve(tx, binding, taskId, purpose) {
      const task = await tx.task(taskId), cp = task?.state.checkpoint;
      const admittedCheck = purpose === "check" && task?.kind === "promi.scheduled-return" &&
        !finished(task) && cp && typeof cp === "object" && !Array.isArray(cp) && cp.phase === "check";
      if (admittedCheck || purpose === "settle") assertRetained(); else host.assertAdmission();
      const row = host.row(binding.publicId);
      const mapping = (await tx.doc(ConversationDirectory)).chats.find(c => c.publicId === binding.publicId);
      if (!row || isArchived(binding.publicId, row) || rowIdentity(row) !== binding.identity || !mapping) throw new Error("Schedule target no longer exists");
      const current = await ready(tx, mapping.id, binding.publicId, binding.identity);
      const source = await tx.conversation(binding.source);
      const sourceState = await tx.doc(ProductChat, binding.source);
      const receipt = (await tx.doc(Schedules, binding.source)).items.find(i => i.task === taskId);
      if (!source || source.owner || sourceState.phase !== "ready" || sourceState.publicId !== binding.publicId ||
          sourceState.rowIdentity !== binding.identity || !includesSource(mapping.id, current.archives, binding.source) ||
          !receipt || receipt.cancelled || !ownsReceipt(binding, receipt) ||
          !matchesTask(binding, receipt, task) || task.abortRequested || finished(task)) {
        throw new Error("Schedule source/root binding is invalid");
      }
      // Settlement does not renew model authority. Delivery/check setup need a usable selection.
      if (purpose !== "settle") await host.assertModel(tx, mapping.id, binding.publicId);
      return mapping.id;
    },
  };
  return product;
}

function object(value: JsonValue | undefined): { [key: string]: JsonValue } | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}
function summary(waits: ReadonlyMap<string, readonly ScheduledDeferredWait[]>): Record<string, DeferredWaitSummary> {
  return Object.fromEntries([...waits].filter(([, rows]) => rows.length).map(([id, rows]) => [id, {
    count: rows.length, nextDueAt: rows[0]!.dueAt,
    ...(rows[0]?.poll?.progress === undefined ? {} : { progress: rows[0].poll.progress }),
  }]));
}

/** A disposable, passive read model over actual native persisted docs + task records.
 * No hydration, inference, auth acquisition, timers, replacement queue or delivery.
 * AppState receives summaries only; even the private cache contains no code/evidence/reminder. */
export class NativeScheduleView {
  private waits = new Map<string, ScheduledDeferredWait[]>();
  private listeners = new Set<() => void>();
  private readonly scope = new AsyncResource("PromiScheduleView");
  private observation?: ReturnType<Harness["observeCommits"]>;
  private refreshing?: Promise<void>;
  private dirty = false;
  private closed = false;
  private constructor(private readonly engine: Harness,
    private readonly row: (publicId: string) => Row | undefined, private readonly failed: () => void,
    private readonly archived: (publicId: string) => boolean = () => false) {}
  static async open(engine: Harness, schedules: ReturnType<typeof createSchedules>, row: (id: string) => Row | undefined, failed: () => void, archived?: (publicId: string) => boolean) {
    schedules.assertBoundTo(engine);
    const view = new NativeScheduleView(engine, row, failed, archived);
    // Observer never calls Harness or awaits on its commit line.
    view.observation = engine.observeCommits({ advance: () => view.request(), end: () => {} });
    try { view.waits = await view.load(); await view.refresh(); return view; }
    catch (error) { view.observation.detach(); view.scope.emitDestroy(); throw error; }
  }
  private activeRow(publicId: string) {
    const row = this.row(publicId);
    return row && !row.archived && !this.archived(publicId) ? row : undefined;
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  summaries(): Record<string, DeferredWaitSummary> { return summary(new Map([...this.waits].filter(([id]) => this.activeRow(id)))); }
  list(publicId: string): DeferredWaitListResponse {
    // Never return retained rows after product deletion or archiving (which live in another DB).
    if (!this.activeRow(publicId)) return { waits: [] };
    return deferredWaitListResponseSchema.parse({ waits: this.waits.get(publicId) ?? [] });
  }
  /** Await this at the authenticated list boundary. AppState snapshots remain synchronous. */
  async refresh() { this.request(); while (this.refreshing) await this.refreshing; }
  private request() {
    if (this.closed) return;
    this.dirty = true;
    if (this.refreshing) return;
    this.refreshing = Promise.resolve().then(() => this.scope.runInAsyncScope(async () => {
      while (this.dirty && !this.closed) {
        this.dirty = false;
        const next = await this.load();
        if (this.closed) return;
        if (JSON.stringify([...next]) !== JSON.stringify([...this.waits])) {
          this.waits = next; for (const listener of this.listeners) listener();
        }
      }
    })).catch(() => {
      this.dirty = false; this.waits.clear();
      for (const listener of this.listeners) listener();
      this.failed();
    }).finally(() => { this.refreshing = undefined; if (this.dirty && !this.closed) this.request(); });
  }
  private load() {
    return this.engine.commit(async tx => {
      const result = new Map<string, ScheduledDeferredWait[]>();
      const directory = await tx.doc(ConversationDirectory);
      const roots = await tx.doc(ScheduleRoots);
      for (const root of roots.items) {
        const row = this.activeRow(root.publicId), mapping = directory.chats.find(c => c.publicId === root.publicId);
        if (!row || rowIdentity(row) !== root.identity || !mapping) continue;
        // Passive product readiness, deliberately not model availability/auth/lifecycle acquisition.
        try {
          const current = await ready(tx, mapping.id, root.publicId, root.identity);
          if (!includesSource(mapping.id, current.archives, root.source)) continue;
        } catch { continue; }
        const source = await tx.doc(ProductChat, root.source);
        if (source.phase !== "ready" || source.publicId !== root.publicId || source.rowIdentity !== root.identity) continue;
        const items = (await tx.doc(Schedules, root.source)).items;
        for (const item of items) {
          if (item.cancelled || !ownsReceipt(root, item)) continue;
          const task = await tx.task(item.task);
          if (!matchesTask(root, item, task) || task.abortRequested || finished(task)) continue;
          const spec = validateSchedule(JSON.parse(item.payload), true);
          const cp = object(task.state.checkpoint);
          const dueAt = cp?.at;
          if (typeof dueAt !== "number" || !Number.isSafeInteger(dueAt) || dueAt <= 0) throw new Error("Invalid persisted schedule deadline");
          const phase = cp?.phase;
          // Older delivery checkpoints carried the pre-check counters too.
          const delivered = phase === "deliver" ? object(cp?.result)?.checks : undefined;
          const checks = typeof delivered === "number" ? delivered : typeof cp?.checks === "number" ? cp.checks : item.last?.result.checks ?? 0;
          const wait: ScheduledDeferredWait = {
            id: `deferred:${item.task}`, title: spec.title, dueAt,
            status: phase === "check" || phase === "deliver" || phase === "settle" ? "delivering" : "pending",
            ...(spec.kind === "repeat" ? { intervalMs: spec.everyMs } : {}),
            ...(spec.kind === "until" ? { poll: { checkCount: checks, maxChecks: spec.maxChecks, ...(item.progress === undefined ? {} : { progress: item.progress }) } } : {}),
          };
          const rows = result.get(root.publicId) ?? []; rows.push(wait); result.set(root.publicId, rows);
        }
      }
      for (const rows of result.values()) rows.sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id));
      // All values are detached scalar DTOs before transaction overlays expire.
      return result;
    }, bg);
  }
  async cancel(publicId: string, id: string): Promise<DeferredWaitCancelResult> {
    return { id, cancelled: await this.cancelMatching(publicId, { id }) };
  }
  async cancelAll(publicId: string, identity: string) {
    await this.cancelMatching(publicId, { identity });
  }
  private async cancelMatching(publicId: string, request: { id: string } | { identity: string }) {
    const { jobs, changed } = await this.engine.commit(async tx => {
      // A user cancellation requires a ready selection and its archive chain.
      // Revocation already removed readiness: fence ALL roots of that row identity,
      // including previously fenced tasks whose abort may have been interrupted.
      const single = "id" in request;
      let selected: ConversationId | undefined;
      let archives: readonly ConversationId[] = [];
      let identity: string;
      if (single) {
        const row = this.row(publicId);
        selected = (await tx.doc(ConversationDirectory)).chats.find(c => c.publicId === publicId)?.id;
        if (!row || selected === undefined) throw new Error("Unknown product chat");
        identity = rowIdentity(row);
        archives = (await ready(tx, selected, publicId, identity)).archives;
      } else identity = request.identity;
      const result = { jobs: [] as TaskId[], changed: false };
      for (const root of (await tx.doc(ScheduleRoots)).items) {
        if (root.publicId !== publicId || root.identity !== identity ||
            (selected !== undefined && !includesSource(selected, archives, root.source))) continue;
        for (const item of (await tx.doc(Schedules, root.source)).items) {
          if ((single && `deferred:${item.task}` !== request.id) || !ownsReceipt(root, item)) continue;
          const task = await tx.task(item.task);
          if (!matchesTask(root, item, task)) throw new Error("Invalid schedule root");
          if (single && !item.cancelled && finished(task)) return result;
          // A previous request may have stopped after committing the fence.
          // Rejoin its abort without claiming to have cancelled it twice.
          if (!item.cancelled) result.changed = true;
          item.cancelled = true;
          if (task.state.status !== "terminal") result.jobs.push(task.id);
          if (single) return result;
        }
      }
      return result;
    }, bg);
    // The transaction already fenced delivery. Join by the validated native
    // IDs, even if another schedule retired a receipt in the meantime.
    for (const task of jobs) await abortScheduledTask(this.engine, task, bg);
    await this.refresh();
    return changed;
  }
  async cancelDeleted(publicId: string, identity: string) {
    await this.cancelAll(publicId, identity);
  }
  async close() {
    this.closed = true; this.observation?.detach(); await this.refreshing;
    this.listeners.clear(); this.scope.emitDestroy();
  }
}
