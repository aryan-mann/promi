import { randomUUID } from "node:crypto";
import { ConversationDirectory, conversationExecution } from "@promi/runtime";
import { defineDoc, InboxDoc, LiveDoc, type ConversationId, type Cursor, type Tx } from "@promi/runtime/native";
import { delegatedBy } from "../../chats/service/conversations.js";
import type { StoredSession } from "../../chats/session-store.js";
import type { NativeProductApprovalPlans } from "./approval-plans.js";
import type { NativeProductBindingsOptions as Host } from "./bindings.js";
import { notificationDetails } from "./notify.js";
import { NotificationBatch, WorkerBlocker } from "./notifications.js";
import { bg, ready, rowIdentity } from "./state.js";
import type { ProductCall } from "./tool-contracts.js";

// Record only the last human-approved intent, not a replayable grant or a claim that
// every target changed. A nonempty Pi batch gives us the synchronous beforeCommit fence.
const Review = defineDoc<{ id: string; archive: boolean; targets: string[] }>({
  kind: "promi.worker-review", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ id: "", archive: false, targets: [] }), checkpointWhen: () => true,
});

function coordinator(o: Host, call: ProductCall) {
  call.assertCurrent();
  const p = call.principal, member = o.store.projectForChat(p.chatId);
  if (p.role !== "coordinator" || p.temporary || p.automation || p.unattended || !p.interactive ||
      member?.role !== "coordinator" || member.project.id !== p.projectId || member.project.archived ||
      member.project.coordinatorChatId !== p.chatId || o.store.get(p.chatId)?.archived !== false) {
    throw new Error("Only the current coordinator of an active project can manage its workers");
  }
  return member.project;
}

// Before worker reports carried a durable flag, only the coordinator had this information.
// Read the original structured records once per coordinator branch, outside the writer.
// New reports always override this baseline in the transaction that admits them.
const earlierReports = new WeakMap<Host, Map<ConversationId, Set<string>>>();
async function previousBlockers(o: Host, call: ProductCall, projectId: string) {
  const chat = await o.service.native.conversation(call.principal.chatId);
  const conversationId = chat.id;
  if (conversationId !== call.principal.conversationId) throw new Error("Coordinator changed");
  const cache = earlierReports.get(o) ?? new Map<ConversationId, Set<string>>();
  earlierReports.set(o, cache);
  const existing = cache.get(conversationId);
  if (existing) return existing;
  const blocked = new Set<string>();
  let cursor: Cursor | undefined;
  do {
    call.assertCurrent();
    const page = await chat.entries({ order: "ascending" }, 64, cursor, bg);
    for (const entry of page.items) {
      if (entry.kind !== "promi.notification") continue;
      const report = notificationDetails(entry.data);
      if (report?.project?.id !== projectId) continue;
      const event = report.project.event;
      if (event === "blocker") blocked.add(report.source.chatId);
      if (event === "ready" || event === "completion") blocked.delete(report.source.chatId);
    }
    cursor = page.next;
  } while (cursor);
  cache.set(conversationId, blocked);
  return blocked;
}

function metadataStamp(o: Host, row: StoredSession) {
  return JSON.stringify([o.store.productRoleEpoch(row.id), row.title, row.updatedAt, row.resources]);
}

function protections(o: Host, row: StoredSession, owner: string) {
  const reasons: string[] = [], id = row.id;
  if (row.kind !== "chat" || row.temporary || row.parentChatId || row.automationRun || o.automations.isRunChat(id)) reasons.push("protected");
  if (row.visibility !== "background") reasons.push("foreground");
  if (row.visibilitySetBy === "user" || row.userManagedTitle) reasons.push("human-managed");
  if (row.visibilitySetBy !== "model" && row.visibilitySetBy !== "user") reasons.push("not delegated");
  if (row.pinned) reasons.push("pinned");
  if ((row.snoozedTill ?? 0) > Date.now()) reasons.push("snoozed");
  if (row.archived && !o.store.workerArchiveOwned(id, owner)) reasons.push("archived separately");
  if (o.interactions.snapshot().some(i => i.sessionId === id)) reasons.push("awaiting input");
  if (o.store.chatChangeReceipts().some(r => r.chatId === id)) reasons.push("pending change");
  if (o.subscriptions?.cards(id).some(w => w.status !== "expired" && w.status !== "paused")) reasons.push("watch");
  if (o.hasTemporaryServer?.(id) || o.service.agentComputerBroker().sessions(id).length) reasons.push("live session");
  return reasons;
}

// Read durable work, including background tasks on earlier branches. No agent activation,
// cancellation, tool calls or transcript text matching. Unknown ownership fails closed.
async function inspect(tx: Tx, o: Host, row: StoredSession, owner: string, previouslyBlocked: boolean) {
  const id = row.id, metadata = metadataStamp(o, row);
  const current = (await tx.doc(ConversationDirectory)).chats.find(c => c.publicId === id)?.id;
  if (current === undefined) throw new Error("Missing worker");
  const state = await ready(tx, current, id, rowIdentity(row));
  const first = await tx.scanEntries({ conversationId: current, order: "ascending" }, 4);
  const last = (await tx.scanEntries({ conversationId: current }, 1)).items[0]?.id;
  const reasons = protections(o, row, owner);
  if (delegatedBy(first.items, row) !== owner) reasons.push("not delegated by this coordinator");
  const phase = conversationExecution(await tx.doc(LiveDoc, current)).phase;
  const queued = (await tx.doc(InboxDoc, current)).items.length;
  if (phase !== "idle") reasons.push("running");
  if (queued) reasons.push("queued");
  const blocked = (await tx.doc(WorkerBlocker, current)).blocked ?? previouslyBlocked;
  if (blocked) reasons.push("blocker");
  for (const conversationId of [current, ...state.archives]) {
    if ((await tx.doc(NotificationBatch, conversationId)).pending.length) reasons.push("pending review");
    for (const status of ["pending", "running", "waiting", "sleeping", "completing"] as const) {
      const page = await tx.scanTasks({ conversationId, status }, 50);
      if (page.next !== undefined) reasons.push("additional work");
      for (const task of page.items) reasons.push(task.kind === "promi.scheduled-return" ? "scheduled" : task.background ? "background work" : "running");
    }
  }
  return { metadata, current, last, summary: { id, title: row.title, visibility: row.visibility ?? "foreground", archived: row.archived,
    phase, queued, blocked, awaitingInput: reasons.includes("awaiting input"), scheduled: reasons.includes("scheduled"),
    links: row.resources.length, reasons: [...new Set(reasons)],
    eligible: reasons.length ? null : row.archived ? "restore" : "archive" } };
}

type Candidate = Awaited<ReturnType<typeof inspect>>;
export async function projectWorkers(o: Host, approvals: NativeProductApprovalPlans, call: ProductCall,
  operation: "workers" | "archive_workers" | "restore_workers", ids?: readonly string[], offset = 0) {
  const project = coordinator(o, call), owner = project.coordinatorChatId;
  const archive = operation === "archive_workers", preview = operation === "workers";
  if (!preview && !ids?.length) throw new Error("Preview workers, then select explicit worker_ids");
  const members = o.store.threads().filter(t => t.projectId === project.id).map(t => t.chatId);
  const counts = { background: 0, foreground: 0, archived: 0, unavailable: 0 };
  for (const id of members) {
    const row = o.store.get(id);
    counts[!row ? "unavailable" : row.archived ? "archived" : row.visibility ?? "foreground"]++;
  }
  const selected = ids ?? members.slice(offset, offset + 50);
  const blocked = selected.length ? await previousBlockers(o, call, project.id) : new Set<string>();
  const inspectOne = async (tx: Tx, id: string) => {
    const row = o.store.get(id), member = o.store.projectForChat(id);
    if (!row || member?.role !== "thread" || member.project.id !== project.id) return;
    return inspect(tx, o, row, owner, blocked.has(id));
  };
  const { engine } = o.service.native;
  const rows = new Map<string, Candidate>();
  for (const id of selected) {
    coordinator(o, call);
    if (!members.includes(id)) continue;
    const item = await engine.commit(tx => inspectOne(tx, id), bg).catch(() => undefined);
    if (item) rows.set(id, item);
  }
  await call.revalidate(); coordinator(o, call);
  const unavailable = selected.filter(id => !rows.has(id));
  if (preview) return { project: project.name, total: members.length, counts, workers: [...rows.values()].map(r => r.summary), unavailable,
    ...(!ids && offset + selected.length < members.length ? { nextOffset: offset + selected.length } : {}) };
  const targets: string[] = [], skipped = unavailable.map(id => ({ id, reasons: ["unavailable"] }));
  for (const [id, { summary }] of rows) {
    if (summary.eligible === (archive ? "archive" : "restore")) targets.push(id);
    else skipped.push({ id, reasons: summary.reasons.length ? summary.reasons : [archive ? "already archived" : "already open"] });
  }
  if (!targets.length) return { changed: [], skipped };
  const verb = archive ? "Archive" : "Restore";
  const plan = approvals.prepare(call, {
    title: `${verb} ${targets.length} background thread${targets.length === 1 ? "" : "s"}?`, confirmLabel: verb,
    message: `${project.name} · History, files and links stay intact. This doesn't mark work accepted. Check for external demos or services before confirming.`,
    details: { label: "Selected threads and exclusions", format: "json", content: JSON.stringify({
      selected: targets.map(id => ({ id, title: rows.get(id)!.summary.title })), skipped,
    }, null, 2) },
  }, async guard => {
    if (!guard) throw new Error("Worker changes require confirmation");
    const admitted: string[] = [];
    let changed: string[] | undefined;
    const conversation = await o.service.native.conversation(owner);
    if (conversation.id !== call.principal.conversationId) throw new Error("Coordinator changed");
    // Product storage is the sole owner of the change and undo receipt. The native
    // intent is not an atomic second store: even if its persistence fails, refresh
    // the committed rows and require a new preview rather than replaying a write.
    try {
      await conversation.commit(async tx => {
        for (const id of targets) {
          const item = await inspectOne(tx, id);
          const original = rows.get(id)!;
          if (item?.summary.eligible === (archive ? "archive" : "restore") && item.current === original.current &&
              item.last === original.last && item.metadata === original.metadata) admitted.push(id);
          else skipped.push({ id, reasons: item?.summary.reasons.length ? item.summary.reasons : ["changed since preview"] });
        }
        Object.assign(await tx.doc(Review, conversation.id), { id: randomUUID(), archive, targets });
      }, bg, { beforeCommit: () => {
        guard(); coordinator(o, call);
        changed = o.store.archiveWorkers(owner, admitted, archive, id => {
          guard(); coordinator(o, call);
          const row = o.store.get(id), item = rows.get(id)!;
          return !!row && row.archived !== archive && !protections(o, row, owner).length &&
            o.store.projectForChat(id)?.project.id === project.id && item.metadata === metadataStamp(o, row);
        });
      } });
    } finally {
      if (changed?.length) o.appState.refresh("chats");
    }
    if (!changed) throw new Error("Worker change was not admitted; check workers again");
    for (const id of admitted) if (!changed.includes(id)) skipped.push({ id, reasons: ["protected or changed"] });
    return { changed, skipped, undo: changed.length ? { operation: archive ? "restore_workers" : "archive_workers", worker_ids: changed } : null };
  });
  return plan.execute(call, { cancelled: true, changed: [], skipped });
}
