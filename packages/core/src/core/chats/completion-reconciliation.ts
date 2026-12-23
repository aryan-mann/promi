import type { SessionStore } from "./session-store.js";
import { CompletionHead, completionPages, migrateCompletions } from "../system/product-tools/events.js";
import type { ConversationId, Harness } from "@promi/runtime/native";
import { BACKGROUND_CONTEXT as bg } from "@earendil-works/chord/context";

type Page = { events: { at: number; startedAt: number; replies: number }[]; unknownBefore?: number };
/** Preserve uncertainty even when every retained legacy event was already reconciled. */
export function applyCompletionGap(store: SessionStore, id: string, unknownBefore: number | undefined) {
  const row = store.get(id);
  if (!row || unknownBefore === undefined || (row.lastViewedAt ?? 0) >= unknownBefore ||
      (row.unreadCount === undefined && row.firstUnreadAt === undefined)) return false;
  store.patch(id, { unreadCount: undefined, firstUnreadAt: undefined });
  return true;
}

/** Synchronous read + actual SQLite patch. lastCompletedAt and unread changes are
 * committed by SessionStore.patch in the SAME product transaction. No native ack
 * is needed; replay reads this receipt, not an in-memory or native-side cursor. */
export function applyCompletionPage(store: SessionStore, id: string, page: Page) {
  const row = store.get(id); if (!row) return false;
  const events = page.events.filter(e => e.at > (row.lastCompletedAt ?? 0));
  if (!events.length) return false;
  const unread = events.filter(e => e.at > (row.lastViewedAt ?? 0) && e.replies > 0);
  const unknown = page.unknownBefore !== undefined && (row.lastViewedAt ?? 0) < page.unknownBefore;
  const count = unread.reduce((sum, e) => sum + e.replies, row.unreadCount ?? 0);
  if (!Number.isSafeInteger(count)) throw new Error("Unread counter overflow");
  const last = events.at(-1)!;
  store.patch(id, { lastCompletedAt: last.at, updatedAt: Math.max(row.updatedAt, last.at),
    unreadCount: unknown || !count ? undefined : count,
    firstUnreadAt: unknown || !count ? undefined : row.firstUnreadAt ?? unread[0]?.startedAt });
  return true;
}

/** Two stores, deliberately two commits. The native fence orders later completions
 * strictly AFTER this view, including same-millisecond completions. If we die before
 * the product patch, attention remains (safe false-positive); this is not atomicity.
 * Reconstruct already-reconciled post-fence replies before clearing old counts. */
export async function beginNativeView(engine: Harness, owner: ConversationId, store: SessionStore, id: string, now: number) {
  const initial = store.get(id); if (!initial) return;
  const initialViewed = initial.lastViewedAt;
  const fence = await engine.commit(async tx => {
    await migrateCompletions(tx, owner);
    const head = await tx.doc(CompletionHead, owner);
    head.at = Math.max(head.at, now, initial.lastCompletedAt ?? 0, initial.lastNotificationAt ?? 0, initialViewed ?? 0);
    if (!Number.isSafeInteger(head.at) || head.at < 0) throw new Error("Invalid view fence");
    return head.at;
  }, bg);
  return { fence, initialViewed };
}
export async function finishNativeView(engine: Harness, owner: ConversationId, store: SessionStore, id: string, view: { fence: number; initialViewed: number | undefined }, signal?: AbortSignal) {
  const { fence, initialViewed } = view;
  // Reconciliation can advance during the page reads. Retry if its durable receipt
  // is newer than the journal snapshot we read. There is no await between the final
  // receipt read and patch, so the process-owned SessionStore cannot race that pair.
  for (;;) {
    let through = fence;
    // Accumulate only totals, never an unbounded event array.
    let replies = 0, first: number | undefined;
    const receipt = store.get(id)?.lastCompletedAt ?? 0;
    for await (const page of completionPages(engine, owner, fence)) {
      for (const event of page.events) {
        through = Math.max(through, event.at);
        if (event.at <= receipt && event.replies > 0) { replies += event.replies; first ??= event.startedAt; }
      }
    }
    const current = store.get(id); if (signal?.aborted || !current || current.lastViewedAt !== initialViewed) return; // later explicit view/unread wins
    if ((current.lastCompletedAt ?? 0) !== receipt || receipt > through) continue;
    if (!Number.isSafeInteger(replies)) throw new Error("Unread counter overflow");
    store.patch(id, { lastViewedAt: fence, unreadCount: replies || undefined, firstUnreadAt: first });
    return;
  }
}
export async function markNativeViewed(engine: Harness, owner: ConversationId, store: SessionStore, id: string, now: number, signal?: AbortSignal) {
  const view = await beginNativeView(engine, owner, store, id, now);
  if (view && !signal?.aborted) await finishNativeView(engine, owner, store, id, view, signal);
}
