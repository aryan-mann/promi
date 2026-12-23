import { conversationExecution } from "./execution";
import { createHash } from "node:crypto";
import { copyJson } from "@earendil-works/chord/json";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  defineDocFamily, InboxDoc, LiveDoc, type Conversation, type Harness, type InboxItem,
  type JsonObject, type SubmissionId, type TaskId, type Tx, type UserInput,
} from "@earendil-works/pi-durable";

/** Opaque stable UI identity, derived from native identity without storing another queue. */
export function queueItemId(conversationId: number, submissionId: number): string {
  const hex = createHash("sha256").update(`promi-inbox:${conversationId}:${submissionId}`).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}
export function queuedText(content: UserInput): string {
  return typeof content === "string" ? content : content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
}
/** Clock metadata does not change an ordinary draft into a protected system entry. */
export function isOrdinaryQueuedMessage(item: InboxItem): item is Exclude<InboxItem, { mode: "write" }> {
  if (item.mode === "write") return false;
  if (item.entry === undefined) return true;
  const data = item.entry.data;
  return item.entry.kind === "promi.user-clock" && !!data && typeof data === "object" && !Array.isArray(data)
    && Object.keys(data).length === 1 && typeof data.messageTimezone === "string";
}
/** Detach native draft proxies without changing their supported representation. */
function detachedInput(content: UserInput): UserInput { return typeof content === "string" ? content : content.map((block) => ({ ...block })); }
function detachedObject(value: JsonObject): JsonObject {
  const copied = copyJson(value);
  if (typeof copied !== "object" || copied === null || Array.isArray(copied)) throw new Error("Invalid native inbox object");
  return copied;
}
function detachedMessage(item: Exclude<InboxItem, { mode: "write" }>, content = detachedInput(item.content)) {
  return { ...item, content, ...(item.entry ? { entry: {
    kind: item.entry.kind, ...(item.entry.data === undefined ? {} : { data: copyJson(item.entry.data) }),
  } } : {}) };
}

function detachedItem(item: InboxItem): InboxItem {
  if (item.mode === "write") return { ...item, entry: detachedObject(item.entry) };
  return detachedMessage(item);
}

// Both v1 addresses and payloads must remain readable, including by an older build after rollback.
const Forced = defineDocFamily<{ submission?: SubmissionId; selected: SubmissionId[] }, null>({
  family: true, kind: "promi.force-queue", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ selected: [] }), checkpointWhen: () => true,
});
const ProductForced = defineDocFamily<{ submission?: SubmissionId }, null>({
  family: true, kind: "promi.product-force", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({}), checkpointWhen: () => true,
});

async function cancelTask(engine: Harness, id: TaskId) {
  await engine.abortTask(id, context);
  await engine.waitForTask(id, context);
}

/** Conversation.abort would withdraw the queued inputs too. Leave them and background owners alone. */
export async function cancelCurrent(engine: Harness, chat: Conversation): Promise<void> {
  const tasks = conversationExecution(await engine.snapshot(LiveDoc, chat.id, context)).taskIds;
  await Promise.all(tasks.map(id => cancelTask(engine, id)));
}

type QueuePolicy = {
  authorize(tx: Tx): Promise<void>;
} & ({ kind: "runtime" } | {
  kind: "product";
  validateEdit(text: string): void;
  maxCombinedChars: number;
});

/** Callers serialize force sends per public chat, starting BEFORE resolving its current conversation. */
export function createConversationQueue(engine: Harness, chat: Conversation, policy: QueuePolicy) {
  const itemId = (item: InboxItem) => queueItemId(chat.id, item.id);
  async function guarded<T>(run: (tx: Tx) => Promise<T>) {
    return chat.commit(async tx => {
      await policy.authorize(tx);
      return run(tx);
    }, context);
  }

  async function edit(id: string, text: string, expectedText: string) {
    await guarded(async tx => {
      if (policy.kind === "product") policy.validateEdit(text);
      else if (text.length > 60_000) throw new Error("Queued message exceeds the text limit");
      const inbox = await tx.doc(InboxDoc, chat.id);
      const item = inbox.items.find(item => itemId(item) === id);
      if (!item || !isOrdinaryQueuedMessage(item)) throw new Error("This ordinary queued message is no longer editable");
      if (queuedText(item.content) !== expectedText) throw new Error("Queued message changed in another view");
      const original = detachedInput(item.content);
      item.content = typeof original === "string" ? text : [{ type: "text", text }, ...original.filter(block => block.type === "image")];
    });
  }

  async function reorder(ids: readonly string[]) {
    const positions = new Map(ids.map((id, index) => [id, index]));
    const count = ids.length;
    await guarded(async tx => {
      const inbox = await tx.doc(InboxDoc, chat.id);
      const conflict = "Pending work changed; refresh before reordering";
      if (positions.size !== count || count !== inbox.items.length) throw new Error(conflict);
      const rank = new Map<SubmissionId, number>();
      for (const item of inbox.items) {
        const position = positions.get(itemId(item));
        if (position === undefined) throw new Error(conflict);
        rank.set(item.id, position);
      }
      // Chord tracks the permutation without reserializing attachments or private write associations.
      inbox.items.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    });
  }

  async function remove(id: string) {
    const selected = await guarded(async tx => {
      const inbox = await tx.doc(InboxDoc, chat.id);
      return inbox.items.find(item => isOrdinaryQueuedMessage(item) && itemId(item) === id)?.id;
    });
    // Pi arbitrates placement races and never deletes history.
    return selected === undefined ? "not_found" as const : engine.abortSubmission(selected, context, chat.id);
  }

  async function send(ids: readonly string[]) {
    const count = ids.length;
    if (count > 1_000) throw new Error("Invalid queue selection");
    const selection = new Set(ids);
    const key = createHash("sha256").update(JSON.stringify([...selection].sort())).digest("hex");
    const requestId = `promi:force:${key}`;

    // Run under the same gate on BOTH sides of cancellation. No transaction draft or
    // previously checked payload can be used for admission after the await.
    async function prepare(tx: Tx) {
      if (!count || selection.size !== count) throw new Error("Invalid queue selection");
      const receipt = policy.kind === "product"
        ? await tx.doc(ProductForced, chat.id, key, null)
        : await tx.doc(Forced, chat.id, key, null);
      if (receipt.submission !== undefined) return { prior: receipt.submission };
      // Pi deduplicates by request ID, not payload. Never combine/settle drafts against
      // an existing continue without the matching durable selection receipt.
      const existing = await tx.submissionByRequest(chat.id, requestId);
      if (existing) {
        const other = policy.kind === "product"
          ? await tx.doc(Forced, chat.id, key, null)
          : await tx.doc(ProductForced, chat.id, key, null);
        if (other.submission === existing.id) return { prior: existing.id };
        throw new Error("Queued delivery is uncertain; check the conversation before sending again");
      }
      const inbox = await tx.doc(InboxDoc, chat.id);
      const chosen = inbox.items.filter(item => selection.has(itemId(item)));
      if (chosen.length !== count || !chosen.every(isOrdinaryQueuedMessage)) throw new Error("Queued selection changed");
      const first = chosen[0];
      if (!first) throw new Error("Empty selection");
      const content: Exclude<UserInput, string> = [];
      for (const item of chosen) {
        if (typeof item.content === "string") content.push({ type: "text", text: item.content });
        else for (const block of item.content) content.push({ ...block });
      }
      if (policy.kind === "product" && JSON.stringify(content).length > policy.maxCombinedChars) throw new Error("Combined message too large");
      return { inbox, first: detachedMessage(first, content), selected: chosen.map(item => item.id), receipt };
    }

    const before = await guarded(async tx => {
      const { prior } = await prepare(tx);
      return prior === undefined ? { tasks: conversationExecution(await tx.doc(LiveDoc, chat.id)).taskIds } : { prior };
    });
    if (before.prior !== undefined) return before.prior;
    if (policy.kind === "product") {
      // Preserve product ordering: wait for the run before stopping compactions.
      for (const id of before.tasks) await cancelTask(engine, id);
    } else {
      await Promise.all(before.tasks.map(id => cancelTask(engine, id)));
    }

    const submission = await guarded(async tx => {
      const batch = await prepare(tx);
      if (batch.prior !== undefined) return batch.prior;
      const { inbox, first, selected, receipt } = batch;
      const remaining = inbox.items.filter(item => !selection.has(itemId(item))).map(detachedItem);
      // Only the combined input is visible to Pi's final boundary. Restore all other
      // drafts in this same commit; no transient shelter queue is ever persisted.
      inbox.items = [{ ...first, mode: "followUp" }];
      const admitted = await chat.submit(tx, { type: "continue", requestId });
      for (const id of selected.slice(1)) tx.settleSubmission(id, { status: "unanswered", reason: "combined", detail: { into: first.id } });
      inbox.items.push(...remaining);
      receipt.submission = admitted;
      if ("selected" in receipt) receipt.selected = selected;
      return admitted;
    });
    engine.resume();
    return submission;
  }

  return { edit, reorder, remove, send };
}
