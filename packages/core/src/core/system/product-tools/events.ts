import { defineDoc, defineDocFamily, defineExtension, defineTask, GenerationTask, hook, runEndTask,
  type ConversationId, type EntryId, type Harness, type Tx,
} from "@promi/runtime/native";
import { BACKGROUND_CONTEXT as bg } from "@earendil-works/chord/context";

type Completion = { answer: EntryId; at: number; startedAt: number; replies: number };
// Existing schema is only a migration source. Never append to its bounded legacy window.
export const ProductEvents = defineDoc<{ events: Completion[] }>({
  kind: "promi.product-events", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ events: [] }), checkpointWhen: () => true,
});
export const CompletionHead = defineDoc<{ count: number; at: number; imported: boolean; unknownBefore?: number }>({
  kind: "promi.completion-head", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ count: 0, at: 0, imported: false }), checkpointWhen: () => true,
});
export const CompletionPages = defineDocFamily<{ events: Completion[] }, null>({
  family: true, kind: "promi.completion-page", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ events: [] }), checkpointWhen: () => true,
});
const CompletionReceipt = defineDocFamily<{ at?: number; startedAt?: number; replies?: number }, null>({
  family: true, kind: "promi.completion-receipt", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({}), checkpointWhen: () => true,
});
const PAGE = 100;
export async function migrateCompletions(tx: Tx, owner: ConversationId) {
  const head = await tx.doc(CompletionHead, owner);
  if (head.imported) return;
  const legacy = await tx.doc(ProductEvents, owner);
  // The previous implementation already discarded evidence. Do not invent an exact
  // unread count for that interval, even when no diagnostic was persisted by it.
  if (legacy.events.length >= 1000) head.unknownBefore = legacy.events[0]!.at;
  for (const event of legacy.events) {
    const page = await tx.doc(CompletionPages, owner, String(Math.floor(head.count / PAGE)), null);
    page.events.push({ ...event }); head.count++; head.at = Math.max(head.at, event.at);
    Object.assign(await tx.doc(CompletionReceipt, owner, String(event.answer), null), { at: event.at, startedAt: event.startedAt, replies: event.replies });
  }
  head.imported = true;
  legacy.events = [];
}
/** Native transaction only; no SessionStore operation occurs inside it. */
export async function recordCompletion(tx: Tx, owner: ConversationId, event: Omit<Completion, "at">, now: number) {
  await migrateCompletions(tx, owner);
  const receipt = await tx.doc(CompletionReceipt, owner, String(event.answer), null);
  if (receipt.at !== undefined) {
    if (receipt.startedAt !== event.startedAt || receipt.replies !== event.replies) throw new Error("Completion receipt payload changed");
    return;
  }
  const head = await tx.doc(CompletionHead, owner), at = Math.max(now, head.at + 1);
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(head.count + 1)) throw new Error("Completion counter overflow");
  const page = await tx.doc(CompletionPages, owner, String(Math.floor(head.count / PAGE)), null);
  page.events.push({ ...event, at }); head.count++; head.at = at;
  Object.assign(receipt, { at, startedAt: event.startedAt, replies: event.replies });
}
/** Stable high-water snapshot; every yielded page is bounded, even after years offline.
 * Binary search avoids rescanning the lifetime journal on every commit. */
export async function* completionPages(engine: Harness, owner: ConversationId, after: number) {
  const head = await engine.snapshot(CompletionHead, owner, bg);
  if (!head?.count) return;
  const end = Math.ceil(head.count / PAGE);
  let low = 0, high = end;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const page = await engine.snapshot(CompletionPages, owner, String(mid), bg);
    if (!page?.events.length) throw new Error("Missing completion journal page");
    if (page.events.at(-1)!.at <= after) low = mid + 1; else high = mid;
  }
  for (let index = low; index < end; index++) {
    const page = await engine.snapshot(CompletionPages, owner, String(index), bg);
    if (!page) throw new Error("Missing completion journal page");
    yield { events: page.events.filter(e => e.at > after && e.at <= head.at), unknownBefore: head.unknownBefore };
  }
}
export function createNativeProductEvents() {
  const record = defineTask<{ first: EntryId; answer: EntryId; last: EntryId }, { phase: "record" }, null>({
    name: "promi.record-completion", version: 1, initial: () => ({ phase: "record" }),
    phases: { record: async (t, r, ctx) => {
      let cursor, replies = 0, startedAt = r.now();
      for (;;) {
        const page = await r.entries({ minEntryId: t.input.first, maxEntryId: t.input.last, order: "ascending" }, 200, cursor, ctx);
        for (const entry of page.items) for (const message of entry.model ?? []) {
          startedAt = Math.min(startedAt, message.timestamp);
          if (message.role === "assistant" && ["stop", "length", "toolUse"].includes(message.stopReason) && message.content.some(b => b.type === "text" && b.text.trim())) replies++;
        }
        if (!page.next) break; cursor = page.next;
      }
      await r.commit(async tx => {
        await recordCompletion(tx, r.conversationId, { answer: t.input.answer, startedAt, replies }, r.now());
        return { status: "terminal", outcome: { status: "completed", result: null } };
      }, ctx);
    } },
    abort: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
  });
  return defineExtension({ name: "promi.product-events", tasks: [record], hooks: [hook(GenerationTask, {
    afterRun: run => ({ tasks: [runEndTask(record, { first: run.first, answer: run.answer, last: run.last })] }),
  })] });
}
