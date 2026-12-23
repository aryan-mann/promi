import { createHash } from "node:crypto";
import { admit, canonical, type PromiRuntime } from "@promi/runtime";
import { configure, defineDoc, InboxDoc, LiveDoc, context,
  type AgentChange, type Conversation, type ConversationId, type EntryId, type SubmissionDraft, type Tx,
} from "@promi/runtime/native";
import { assertLegacySealed } from "@promi/runtime/history";
import { readableHistoricalGap } from "../../chats/historical-gap.js";
import { AppError } from "../../transport/errors.js";
import { HistoryImports } from "../../chats/history-intent.js";

// Parent must EXPORT the existing runtime Directory token, not create a second directory.
// See ADOPTION.md: this is a one-line export plus a re-export in runtime/index.ts.
import { ConversationDirectory } from "@promi/runtime";
export const bg = context.BACKGROUND_CONTEXT;
export const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");

/** Separate databases are deliberately NOT presented as one transaction. A prepared native
 * target cannot execute until its exact product row has been persisted and reconciled. */
export const ProductChat = defineDoc<{
  publicId: string; rowIdentity: string; phase: "unbound" | "preparing" | "ready" | "deleted";
  legacy: boolean; greeting: boolean; archives: ConversationId[];
}>({ kind: "promi.product-chat", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ publicId: "", rowIdentity: "", phase: "unbound", legacy: false, greeting: false, archives: [] }), checkpointWhen: () => true });
export function rowIdentity(row: { id: string; kind: string; createdAt: number }) {
  return hash({ id: row.id, kind: row.kind, createdAt: row.createdAt });
}
export async function ready(tx: Tx, conversation: ConversationId, publicId: string, identity: string) {
  const directory = await tx.doc(ConversationDirectory);
  if (directory.chats.find(c => c.publicId === publicId)?.id !== conversation) throw new Error("Conversation branch changed; reopen it before submitting");
  const migration = (await tx.doc(HistoryImports)).items.find(i => i.publicId === publicId);
  if (migration && (migration.phase !== "reconciled" || migration.active !== conversation || migration.rowIdentity !== identity)) throw new Error("History import is incomplete; no product mutation is authorized");
  if (await readableHistoricalGap(tx, conversation, publicId, identity)) throw new AppError("busy", "Historical gap is read-only; explicit fresh start required");
  const state = await tx.doc(ProductChat, conversation);
  if (state.phase !== "ready" || state.publicId !== publicId || state.rowIdentity !== identity) throw new Error("Conversation is not ready; reconcile its product metadata or finish its approved history import");
  if (state.legacy) await assertLegacySealed(tx, conversation);
  return state;
}
export async function assertOrdinarilyIdle(tx: Tx, id: ConversationId) {
  if ((await tx.doc(LiveDoc, id)).run || (await tx.doc(InboxDoc, id)).items.length) throw new Error("Finish or stop pending work before changing this conversation branch");
  for (const status of ["pending", "running", "waiting", "sleeping", "completing"] as const) {
    const tasks = await tx.scanTasks({ conversationId: id, status }, 1000);
    if (tasks.next !== undefined || tasks.items.some(t => !t.background)) throw new Error("Conversation still owns work");
  }
}
/** Same-commit readiness + native request receipt + actual inbox admission. Never call
 * PromiRuntime.submit() outside this gate from product HTTP, tools, or scheduled delivery. */
export async function admitProduct(runtime: PromiRuntime, conversation: Conversation,
  publicId: string, identity: string, input: SubmissionDraft & { requestId: string },
  authorize: (tx: Tx) => void | Promise<void> = () => {}, onFirstAdmission?: (tx: Tx) => Promise<void>, beforeCommit?: () => void,
) {
  return admit(runtime.engine, conversation, input, {
    kind: "product", onFirstAdmission, beforeCommit,
    async authorize(tx) {
      await ready(tx, conversation.id, publicId, identity);
      await authorize(tx);
    },
  });
}
export async function configureProduct(runtime: PromiRuntime, publicId: string, identity: string, change: AgentChange, authorize: () => void) {
  if (change.extensions !== undefined) throw new Error("Extension selection is host-owned");
  const conversation = await runtime.conversation(publicId);
  await conversation.commit(async tx => {
    await ready(tx, conversation.id, publicId, identity); authorize();
    await configure(tx, conversation.id, change);
    authorize(); // early diagnostic; the writer below is the final authority
  }, bg, { beforeCommit: authorize });
}

/** True native history fork, directory publication and readiness are one native commit.
 * For a rewind the SAME public chat identity is rebound. The old conversation is retained
 * as an archive, not erased; existing observers must be retired after this commit. */
export async function forkProduct(runtime: PromiRuntime, sourceId: string, sourceIdentity: string,
  target: { publicId: string; rowIdentity: string; creation: string; at?: EntryId; change?: AgentChange; replace?: boolean; original?: { id: ConversationId; head?: EntryId }; authorize?: () => void },
) {
  const source = await runtime.conversation(sourceId);
  if (target.original && source.id !== target.original.id) throw new Error("The original conversation branch changed; reopen it");
  const check = () => target.authorize?.();
  check();
  const id = await runtime.engine.commit(async tx => {
    const sourceState = await ready(tx, source.id, sourceId, sourceIdentity);
    if (target.original && await tx.latestEntryId(source.id) !== target.original.head) throw new Error("The original source history changed; no branch was changed");
    await assertOrdinarilyIdle(tx, source.id);
    check();
    const directory = await tx.doc(ConversationDirectory);
    const mapping = directory.chats.find(c => c.publicId === target.publicId);
    if (mapping && !target.replace) {
      if (mapping.creation !== target.creation) throw new Error("Fork intent conflicts with an existing target");
      return mapping.id;
    }
    if (target.replace && (!mapping || mapping.id !== source.id)) throw new Error("The conversation branch changed; reopen it");
    // Empty-prefix rewinds create a genuinely empty native conversation.
    const created = target.at === undefined
      ? await tx.createConversation({ ownership: { kind: "ownerless" } })
      : await tx.forkConversation(source.id, target.at, { ownership: { kind: "ownerless" } });
    if (target.change) await configure(tx, created.id, target.change);
    const state = await tx.doc(ProductChat, created.id);
    state.publicId = target.publicId; state.rowIdentity = target.rowIdentity;
    state.phase = target.replace ? "ready" : "preparing"; state.legacy = false;
    state.archives = target.replace ? [...sourceState.archives, source.id] : [];
    state.greeting = true;
    if (target.replace) {
      const imported = (await tx.doc(HistoryImports)).items.find(i => i.publicId === sourceId);
      if (imported) imported.active = created.id;
    }
    if (mapping) {
      mapping.id = created.id;
      // Explicit rewind publishes a new native branch; its archived legacy source
      // remains in HistoryImports, but the old selected-only execution fence no longer applies.
      if (target.replace) delete mapping.legacy;
    }
    else directory.chats.push({ publicId: target.publicId, id: created.id, creation: target.creation });
    return created.id;
  }, bg, { beforeCommit: check });
  const conversation = await runtime.engine.conversation(id, bg);
  if (!conversation) throw new Error("Native fork disappeared");
  return conversation;
}
