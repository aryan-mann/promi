import { replicatedState } from "@earendil-works/chord";
import { AppError } from "../transport/errors.js";
import * as P from "@promi/protocol";
import { context, type Conversation, type ConversationView, type Cursor, type EntryId, type EntryRecord, type ModelRef } from "@promi/runtime/native";
import type { ChatRuntime } from "./runtime.js";
import type { SessionPresentation } from "../transport/session-presentation.js";
import type { StoredSession } from "./session-store.js";
import { projectDurableConversation } from "./projection.js";
import { hash } from "../system/product-tools/state.js";
import { attributedInput } from "../system/product-tools/notifications.js";

export function productSnapshot(view: ConversationView, row: StoredSession, revision: number, historicalReadOnly = false): P.SessionSnapshot {
  const historicalGap = historicalReadOnly || view.entries.some(e => e.data && typeof e.data === "object" && !Array.isArray(e.data) && e.data.historicalGap === true);
  const snapshot = projectDurableConversation(view, { id: row.id, title: row.title, cwd: row.cwd ?? "", createdAt: row.createdAt, updatedAt: row.updatedAt }, revision);
  return P.chatSnapshotSchema.parse({ ...snapshot, ...(historicalGap ? { name: `[Historical gap — read only] ${row.title}` } : {}),
    transcript: attributedTranscript(snapshot.transcript, view.entries, row) });
}

export function attributedTranscript(items: readonly P.SessionHistoryItem[], entries: readonly EntryRecord[], row: StoredSession) {
  const input = new Map(entries.map(e => [`d-${e.id}-0`, attributedInput(e, row.id, row.title)]));
  const progress = new Set<string>();
  return items.flatMap<P.SessionHistoryItem>(item => {
    const attribution = input.get(item.id);
    if (attribution === undefined) return [item];
    if (attribution === "hidden") return [];
    const note = P.sessionHistoryItemSchema.parse({ id: item.id, timestamp: item.timestamp, role: "notification", ...Object(attribution) });
    // Preserve both durable entries for history and audit. Never pair two changes by plugin name.
    if (note.role === "notification" && note.notificationId && note.source.chatId === row.id && note.source.title === "Promi") {
      if (note.notificationId.length === 64) progress.add(note.notificationId);
      else {
        const pluginProgressId = hash({ id: note.notificationId, stage: "progress" });
        if (progress.has(pluginProgressId)) return [{ ...note, pluginProgressId }];
      }
    }
    return [note];
  });
}

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number };
/** The previous model request's prompt size and whether its provider ever reported prompt caching. */
export type PromptCacheBaseline = { promptTokens: number; reportedCache: boolean };
const CACHE_MISS_MIN_TOKENS = 1_024;

/** Fold one model request into the baseline; a request without prompt tokens keeps the previous one. */
export function nextPromptCacheBaseline(previous: PromptCacheBaseline | undefined, usage: Usage): PromptCacheBaseline | undefined {
  const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  if (promptTokens <= 0) return previous;
  return { promptTokens, reportedCache: (previous?.reportedCache ?? false) || usage.cacheRead + usage.cacheWrite > 0 };
}
/**
 * Tokens the provider re-read uncached although the previous request in the same context had
 * cached them. Providers that never report caching, the first request, and requests after a
 * compaction or reset (no baseline) report nothing.
 */
export function detectPromptCacheMiss(previous: PromptCacheBaseline | undefined, usage: Usage): number | undefined {
  const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  if (!previous || promptTokens <= 0 || (usage.cacheRead + usage.cacheWrite === 0 && !previous.reportedCache)) return undefined;
  const missed = Math.min(previous.promptTokens, promptTokens) - usage.cacheRead;
  return missed > CACHE_MISS_MIN_TOKENS ? missed : undefined;
}
/** Extra cost of reading missed tokens at the full input rate instead of the cache-read rate, per million tokens. */
export function estimateCacheMissAdditionalCost(cost: { input: number; cacheRead: number } | undefined, missedTokens: number): number {
  if (!cost || missedTokens <= 0) return 0;
  return missedTokens * Math.max(0, cost.input - cost.cacheRead) / 1_000_000;
}

export interface ChatActivitySink {
  setSessionContextUsage(id: string, usage: P.SessionContextUsage | undefined): void;
  setConversationMarkers(id: string, markers: readonly P.ConversationMarker[]): void;
  addCacheMissNotice(id: string, missedTokens: number, estimatedAdditionalCost: number): void;
}
export type ActivityModelCatalog = { getModel(provider: string, id: string): { contextWindow: number; cost: { input: number; cacheRead: number } } | undefined };
type ActivityState = {
  conversationId: Conversation["id"]; last?: EntryId; markers: P.ConversationMarker[];
  tokens: number | null; baseline?: PromptCacheBaseline;
};
const COMPACTION_KINDS = new Set(["pi.compaction", "promi.legacy-compaction"]);

/**
 * Context usage, Compacted markers and cache-miss notices for chats a person has opened. Each
 * update reads only entries committed since the last one; a new branch (rewind, replay) rescans.
 * Notices are only raised for requests observed live, never for history found on a rescan.
 */
export class NativeChatActivity {
  private readonly states = new Map<string, ActivityState>();
  private readonly tails = new Map<string, Promise<void>>();
  constructor(private readonly sink: ChatActivitySink, private readonly models: ActivityModelCatalog | undefined) {}
  tracked(publicId: string) { return this.states.has(publicId) || this.tails.has(publicId); }
  /** Refresh a tracked chat; `track` starts tracking it. Updates of one chat run in order. */
  update(publicId: string, conversation: Pick<Conversation, "id" | "entries">, model: ModelRef | undefined, track = false): Promise<void> {
    if (!track && !this.tracked(publicId)) return Promise.resolve();
    const run = (this.tails.get(publicId) ?? Promise.resolve()).then(() => this.refresh(publicId, conversation, model, track));
    const tail = run.catch(() => {}); this.tails.set(publicId, tail);
    void tail.then(() => { if (this.tails.get(publicId) === tail) this.tails.delete(publicId); });
    return run;
  }
  forget(publicId: string) {
    if (!this.states.delete(publicId)) return;
    this.sink.setSessionContextUsage(publicId, undefined);
    this.sink.setConversationMarkers(publicId, []);
  }
  private async refresh(publicId: string, conversation: Pick<Conversation, "id" | "entries">, model: ModelRef | undefined, track: boolean) {
    const previous = this.states.get(publicId);
    if (!previous && !track) return;
    const rescan = !previous || previous.conversationId !== conversation.id;
    const state: ActivityState = rescan ? { conversationId: conversation.id, markers: [], tokens: null } : previous;
    const fresh: EntryRecord[] = [];
    let cursor: Cursor | undefined;
    scan: do {
      const page = await conversation.entries({ order: "descending" }, 200, cursor, context.BACKGROUND_CONTEXT);
      for (const entry of page.items) { if (!rescan && state.last !== undefined && entry.id <= state.last) break scan; fresh.push(entry); }
      cursor = page.next;
    } while (cursor);
    // Forgotten (deleted) while reading.
    if (this.states.get(publicId) !== previous) return;
    for (const entry of fresh.reverse()) this.apply(publicId, state, entry, !rescan);
    this.states.set(publicId, state);
    this.sink.setConversationMarkers(publicId, state.markers);
    const window = model ? this.models?.getModel(model.provider, model.modelId)?.contextWindow : undefined;
    this.sink.setSessionContextUsage(publicId, window && window > 0 ? {
      tokens: state.tokens, contextWindow: window,
      percent: state.tokens === null ? null : state.tokens / window * 100,
    } : undefined);
  }
  private apply(publicId: string, state: ActivityState, entry: EntryRecord, live: boolean) {
    state.last = entry.id;
    if (COMPACTION_KINDS.has(entry.kind) || entry.kind === "pi.reset") {
      state.baseline = undefined; state.tokens = null;
      const at = entry.model?.find(message => message.role === "user")?.timestamp;
      if (COMPACTION_KINDS.has(entry.kind) && at !== undefined && Number.isFinite(at)) {
        state.markers = [...state.markers, { id: `d-${entry.id}-0`, type: "compaction", timestamp: Math.max(0, Math.floor(at)) }];
      }
      return;
    }
    for (const message of entry.model ?? []) {
      if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
      const usage = message.usage;
      const missed = live ? detectPromptCacheMiss(state.baseline, usage) : undefined;
      if (missed !== undefined) this.sink.addCacheMissNotice(publicId, missed, estimateCacheMissAdditionalCost(this.models?.getModel(message.provider, message.model)?.cost, missed));
      state.baseline = nextPromptCacheBaseline(state.baseline, usage);
      const total = usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      if (total > 0) state.tokens = total;
    }
  }
}

export interface NativeChatCommands {
  submit(id: string, message: P.SessionMessage, presentation?: SessionPresentation): Promise<void>;
  steer(id: string, text: string): Promise<void>;
  stop(id: string): Promise<void>;
  configure(id: string, ref?: P.ModelRef, effort?: P.ThinkingLevel): Promise<void>;
}
type Watch = Awaited<ReturnType<import("@promi/runtime/native").Conversation["watch"]>>;
/** Observation/command capability ONLY. Closing the last lease detaches this watch and does
 * not cancel or retain a native agent, queue, timer, extension context, or execution runtime. */
export class NativeChatObservation implements ChatRuntime {
  readonly state;
  readonly closed: Promise<void>;
  private finishClosed!: () => void;
  private disposed = false;
  private revision = 0;
  constructor(readonly sessionId: string, private readonly watch: Watch, private readonly row: () => StoredSession, private readonly commands: NativeChatCommands, private readonly historicalReadOnly = false) {
    this.closed = new Promise(resolve => { this.finishClosed = resolve; });
    this.state = replicatedState(productSnapshot(watch.value, row(), this.revision++, historicalReadOnly));
    watch.start(async call => { if (call.kind === "value" && !this.disposed) this.state.replace(context.BACKGROUND_CONTEXT, productSnapshot(call.value, row(), this.revision++, this.historicalReadOnly)); });
    void watch.closed.then(() => this.finish());
  }
  get isDisposed() { return this.disposed; }
  submitMessage(message: P.SessionMessage, presentation?: SessionPresentation) {
    this.assertOpen(); presentation?.assertCurrent();
    return this.commands.submit(this.sessionId, message, presentation);
  }
  steer(input: { text: string }) { this.assertOpen(); return this.commands.steer(this.sessionId, input.text); }
  abort() { this.assertOpen(); return this.commands.stop(this.sessionId); }
  setModel(ref: P.ModelRef) { this.assertOpen(); return this.commands.configure(this.sessionId, ref); }
  setThinking(effort: P.ThinkingLevel) { this.assertOpen(); return this.commands.configure(this.sessionId, undefined, effort); }
  setModelEffort(ref: P.ModelRef, effort: P.ThinkingLevel) { this.assertOpen(); return this.commands.configure(this.sessionId, ref, effort); }
  async dispose() { await this.watch.stop(); this.finish(); }
  private assertOpen() { if (this.historicalReadOnly) throw new AppError("busy", "Historical gap is read-only; explicit fresh start required"); if (this.disposed) throw new Error("Conversation observation is closed; reopen the chat"); }
  private finish() { if (!this.disposed) { this.disposed = true; this.finishClosed(); } }
}
