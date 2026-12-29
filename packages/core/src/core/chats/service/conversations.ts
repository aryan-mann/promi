import { measurePerformance } from "../../lifecycle/performance.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type * as P from "@promi/protocol";
import { cancelCurrent, type AgentChange, type EntryRecord } from "@promi/runtime";
import { AgentDoc, configure, defineDoc, type Conversation, type ConversationId, type Tx } from "@promi/runtime/native";
import { assertLegacySealed } from "@promi/runtime/history";
import { AppError } from "../../transport/errors.js";
import { assertNativePublicationQuiescence, type NativePublicationQuiescence } from "../../system/product-tools/publication-quiescence-proof.js";
import { includeDirectUi } from "../../system/product-tools/tool-groups.js";
import { bg, ProductChat, hash, ready, rowIdentity } from "../../system/product-tools/state.js";
import { readableHistoricalGap } from "../historical-gap.js";
import { isContextEntry } from "../projection.js";
import { HistoryImports } from "../history-intent.js";
import { SessionStore, type StoredSession } from "../session-store.js";
import type { NativePromiServiceOptions } from "./options.js";
import type { ChatIdentity, ChatServicePorts } from "./ports.js";

const CreationTime = defineDoc<{ at: number }>({ kind: "promi.product-created-at", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({ at: 0 }), checkpointWhen: () => true });

/** Whether applying `change`'s extension/tool selection would actually alter `state`.
 * Used to skip redundant SQLite commits during rebind and lazy reconciliation. */
function agentChangeNeedsWrite(
  state: {
    extensions?: readonly string[] | { add?: readonly string[]; remove?: readonly string[] };
    tools?: readonly string[] | { add?: readonly string[]; remove?: readonly string[] };
  } | undefined,
  change: AgentChange,
): boolean {
  const extensions = change.extensions;
  if (extensions === null) {
    if (state?.extensions !== undefined) return true;
  } else if (extensions !== undefined) {
    const expected = "length" in extensions
      ? extensions.map(e => e.name)
      : {
          ...(extensions.add ? { add: extensions.add.map(e => e.name) } : {}),
          ...(extensions.remove ? { remove: extensions.remove.map(e => e.name) } : {}),
        };
    if (!isDeepStrictEqual(state?.extensions, expected)) return true;
  }
  const tools = change.tools;
  if (tools === null) {
    if (state?.tools !== undefined) return true;
  } else if (tools !== undefined) {
    const expected = "remove" in tools
      ? { remove: tools.remove.map(t => t.name) }
      : tools.map(t => t.name);
    if (!isDeepStrictEqual(state?.tools, expected)) return true;
  }
  return false;
}

type ConversationHost = Pick<ChatServicePorts, "require" | "requireMetadataRow" | "now" | "changed" | "diagnostic" | "assertSelection" | "retireObservation" | "computers" | "onChatRetired"> & {
  reconcileEvents(): Promise<void>;
  recoverChatChanges(): Promise<void>;
  requestReconcile(scope: readonly ConversationId[]): void;
  forgetActivity(id: string): void;
  isObserved(id: string): boolean;
};

/** Owns product/native identity binding and the creation and deletion journals. */
export class ChatConversations {
  private readonly owners = new Map<ConversationId, ChatIdentity>();
  private readonly interruptedDeletions = new Set<string>();
  private readonly interruptedAutomations = new Set<string>();
  get identities(): ReadonlyMap<ConversationId, ChatIdentity> { return this.owners; }
  constructor(private readonly options: NativePromiServiceOptions, private readonly host: ConversationHost) {}
  private rootCreationChange(selected: AgentChange["model"]): AgentChange {
    // Public runtime creation never accepts extension selection. The concrete host
    // publishes that selection below, in the same transaction as product readiness.
    const { extensions: _selection, ...change } = this.options.pluginAgentChange?.(selected) ?? {};
    return change;
  }
  static prepareStore(paths: NativePromiServiceOptions["paths"]) {
    const store = SessionStore.load(paths.databaseFile, paths.chatIndexFile, { backupDirectory: paths.databaseBackupDir });
    if (!store.profile()) { const now = Date.now(); store.upsert({ id: randomUUID(), kind: "profile", title: "Promi", sessionFile: "", createdAt: now, updatedAt: now, lastViewedAt: now }); }
    // Renamed from "Ask Promi" (2026-11-28). Only the untouched old default changes; a custom name stays.
    const profile = store.profile();
    if (profile?.title === "Ask Promi") store.patch(profile.id, { title: "Promi" });
    return store;
  }
  /** Call before native.resume(). Imported rows never get an implicit fresh-chat grant. */
  async initialize() {
    const { store } = this.options;
    const backfill = store.needsVisibilityBackfill();
    const workers = new Set<string>();
    if (backfill) {
      const active = new Set(store.projects().filter(p => !p.archived && !p.snoozedTill).map(p => p.id));
      for (const thread of store.threads()) if (active.has(thread.projectId)) workers.add(thread.chatId);
    }
    const delegated: string[] = [];
    for (const row of store.list()) {
      if (row.surface) continue;
      if (row.sessionFile) {
        const imported = (await this.options.native.engine.snapshot(HistoryImports, bg))?.items.find(i => i.publicId === row.id);
        if (imported?.phase === "reconciled") await this.reconcileRow(row.id);
        // Never start or resume an incomplete import during startup.
        continue;
      }
      let conversation: Conversation;
      try { conversation = await this.options.native.conversation(row.id); }
      catch {
        if (row.kind !== "profile" || row.messageCount !== 0) {
          this.host.diagnostic("storage", `Chat ${row.id} has no native conversation; explicit reconciliation is required`); continue;
        }
        // Only a brand-new Main Chat is seeded here. Admission must never fall back to a startup snapshot.
        const seed = this.options.defaults.model === undefined && row.modelRef === undefined ? this.options.modelSettings.chosenModel() : undefined;
        const defaults = seed ? { ...this.options.defaults, model: { provider: seed.provider, modelId: seed.id },
          thinkingLevel: this.options.modelSettings.defaultThinkingLevel(seed.provider, seed.id) } : this.options.defaults;
        conversation = await this.options.native.create(row.id, { ...defaults, ...this.rootCreationChange(defaults.model), cwd: row.cwd ?? this.options.paths.workspaceDir }, hash({ id: row.id, kind: row.kind, cwd: row.cwd ?? this.options.paths.workspaceDir }));
        await conversation.commit(async tx => { const state = await tx.doc(ProductChat, conversation.id); if (state.phase !== "unbound") throw new Error("Profile already bound"); state.phase = "preparing"; state.publicId = row.id; state.rowIdentity = rowIdentity(row); }, bg);
      }
      const product = await this.options.native.engine.snapshot(ProductChat, conversation.id, bg);
      if (product?.phase === "deleted" && product.publicId === row.id && product.rowIdentity === rowIdentity(row)) {
        // Deletion committed its tombstone but stopped before removing the chat. Finish it
        // once scheduling has resumed; aborting its work now would resume every other chat early.
        this.interruptedDeletions.add(row.id);
        continue;
      }
      await this.reconcileRow(row.id);
      // Old project workers had no parent ID. A project fork, however, inherits the
      // source history, so never infer its authorship from a copied first entry.
      if (backfill && !row.visibility && !row.archived && !row.pinned && !row.temporary && !row.userManagedTitle &&
          !row.snoozedTill && row.kind === "chat" && !this.options.automations.isRunChat(row.id) &&
          (row.parentRelation === "subthread" || (!row.parentChatId && workers.has(row.id)))) {
        try {
          if (delegatedBy((await conversation.entries({ order: "ascending" }, 4, undefined, bg)).items, row)) delegated.push(row.id);
        } catch {
          this.host.diagnostic("storage", "Could not verify an older thread’s origin; it remains in the foreground.");
        }
      }
    }
    if (backfill) store.finishVisibilityBackfill(delegated);
    await this.host.reconcileEvents();
    await this.host.recoverChatChanges();
  }
  async reconcileRow(id: string, finalCheck?: () => void) {
    const row = this.host.require(id), conversation = await this.options.native.conversation(id), identity = rowIdentity(row);
    if (await conversation.commit(tx => readableHistoricalGap(tx, conversation.id, id, identity, row.sessionFile), bg, finalCheck ? { beforeCommit: finalCheck } : undefined)) return;
    await conversation.commit(async tx => {
      const migration = (await tx.doc(HistoryImports)).items.find(i => i.publicId === id);
      if (row.sessionFile && (!migration || migration.phase === "importing" || migration.active !== conversation.id || migration.rowIdentity !== identity || migration.sourceSessionFile !== row.sessionFile)) throw new Error("History metadata reconciliation is incomplete");
      const state = await tx.doc(ProductChat, conversation.id);
      if (state.phase === "deleted" || state.publicId !== id || state.rowIdentity !== identity || state.phase === "unbound") throw new Error("Native and product metadata identities disagree; no execution is authorized");
      if (state.legacy) await assertLegacySealed(tx, conversation.id);
      if (state.phase === "preparing" && this.options.pluginAgentChange) {
        const agent = await tx.doc(AgentDoc, conversation.id);
        const change = this.options.pluginAgentChange(agent.model);
        // Keep the parent preparing -> ready SAME-transaction host publication.
        // Creation already set its modelTools; forks retain their as-of learned filter.
        includeDirectUi(agent, change);
        await configure(tx, conversation.id, { ...change, modelTools: undefined });
      }
      state.phase = "ready";
      if (migration) migration.phase = "reconciled";
    }, bg, finalCheck ? { beforeCommit: finalCheck } : undefined);
    for (const [nativeId, owner] of this.owners) if (owner.publicId === id && nativeId !== conversation.id) this.owners.delete(nativeId);
    this.owners.set(conversation.id, { publicId: id, identity });
    const actual = await conversation.agent(bg);
    if (actual.model && row.modelRef !== `${actual.model.provider}/${actual.model.modelId}`) this.options.store.patch(id, { modelRef: `${actual.model.provider}/${actual.model.modelId}` });
    await this.options.notifications.recover(conversation.id);
    // Commits before this identity existed (a fork's own writes) were not attributed to the chat.
    this.host.requestReconcile([conversation.id]);
  }
  /** Lazily reconciles a root chat's dynamic extension/tool filter inside an already-open commit. */
  async reconcileRootAgent(tx: Tx, nativeId: ConversationId): Promise<void> {
    const selection = this.options.rebindSelection?.() ?? this.options.pluginAgentChange;
    if (!selection) return;
    const state = await tx.doc(AgentDoc, nativeId);
    const change = selection(state.model);
    if (!agentChangeNeedsWrite(state, change)) return;
    includeDirectUi(state, change);
    await configure(tx, nativeId, { ...change, modelTools: undefined });
  }
  /** Called ONLY by the all-drained publication owner. Never widens a child.
   * Dynamic root chats resolve extensions from live runtime settings and only write
   * when their stored extension/tool exclusion filter actually differs. Archived chats
   * that are not currently observed reconcile lazily on open or submit. */
  async rebindNativePluginResources(quiescence?: NativePublicationQuiescence) {
    const check = () => { if (quiescence) assertNativePublicationQuiescence(quiescence, this.options.native); };
    check();
    const selection = this.options.rebindSelection?.() ?? this.options.pluginAgentChange;
    if (!selection) return;
    const dirty: Array<{ nativeId: ConversationId; row: StoredSession }> = [];
    for (const [nativeId, owner] of [...this.owners]) {
      check();
      const row = this.options.store.get(owner.publicId);
      // A chat deleted or re-branched since it was recorded is no longer a rebind target.
      if (!row || rowIdentity(row) !== owner.identity) { if (this.owners.get(nativeId) === owner) this.owners.delete(nativeId); continue; }
      if (row.archived && !this.host.isObserved(row.id)) continue;
      const c = await this.options.native.conversation(row.id); check();
      if (c.id !== nativeId) { if (this.owners.get(nativeId) === owner) this.owners.delete(nativeId); continue; }
      const agent = await measurePerformance("reload.owner.read", () => this.options.native.engine.snapshot(AgentDoc, c.id, bg)); check();
      const change = selection(agent?.model);
      if (agentChangeNeedsWrite(agent, change)) dirty.push({ nativeId: c.id, row });
    }
    if (!dirty.length) return;
    await measurePerformance("reload.owner.write", () => this.options.native.engine.commit(async tx => {
      check();
      for (const { nativeId, row } of dirty) {
        check(); await ready(tx, nativeId, row.id, rowIdentity(row)); check();
        const agent = await tx.doc(AgentDoc, nativeId);
        const change = selection(agent.model);
        includeDirectUi(agent, change);
        // Preserve learned/deferred/model-tool preferences during resource publication.
        await configure(tx, nativeId, { ...change, modelTools: undefined }); check();
      }
      tx.addBeforeCommit(check);
    }, bg, { beforeCommit: check })); check();
  }
  async createStored(input: P.CreateChatOptions & { parentRelation?: P.ChatParentRelation }, extra: Partial<StoredSession> = {}, grant?: string, effort?: P.ThinkingLevel, check: () => void = () => {}) {
    check();
    const id = input.id ?? randomUUID(), cwd = input.cwd ?? this.options.paths.workspaceDir;
    if (id.startsWith("v:") || input.parentChatId?.startsWith("v:") || extra.surface) {
      throw new AppError("invalid_request", "A plugin page cannot be used as a conversation or parent chat");
    }
    if (this.options.store.get(id)) throw new AppError("invalid_request", "Chat already exists");
    const model = this.options.modelSettings.resolveChatModel(input.model);
    const selectedEffort = effort ?? (model ? this.options.modelSettings.defaultThinkingLevel(model.provider, model.id) : (this.options.defaults.thinkingLevel ?? undefined));
    if (model) this.host.assertSelection(model, selectedEffort);
    const agent: AgentChange = { ...this.options.defaults, ...this.rootCreationChange(model ? { provider: model.provider, modelId: model.id } : this.options.defaults.model), cwd, ...(model ? { model: { provider: model.provider, modelId: model.id } } : {}), ...(selectedEffort ? { thinkingLevel: selectedEffort } : {}) };
    const creation = hash({ id, name: input.name ?? "New chat", cwd, kind: "chat", parent: input.parentChatId ?? null, relation: input.parentRelation ?? null, model: model ?? null, effort: effort ?? agent.thinkingLevel ?? null, grant: grant ?? null });
    const conversation = await this.options.native.create(id, agent, creation, check);
    const proposed = { id, kind: "chat" as const, createdAt: this.host.now() };
    let createdAt = proposed.createdAt;
    await conversation.commit(async tx => {
      const state = await tx.doc(ProductChat, conversation.id); check();
      // On a retry after metadata write failure, retain the original prepared identity.
      // The fingerprint in PromiRuntime.create() already proved identical creation intent.
      if (state.phase === "unbound") { state.phase = "preparing"; state.publicId = id; state.rowIdentity = rowIdentity(proposed); }
      else if (state.phase !== "preparing" || state.publicId !== id) throw new Error("Native target already belongs to a product row");
    }, bg, { beforeCommit: check });
    // createdAt must survive a failed product write. Store it in a native data-only entry
    // once, read it back on retry; it is not a fabricated conversation message.
    await conversation.commit(async tx => {
      const state = await tx.doc(CreationTime, conversation.id); check();
      if (state.at === 0) state.at = createdAt;
      createdAt = state.at;
      (await tx.doc(ProductChat, conversation.id)).rowIdentity = rowIdentity({ id, kind: "chat", createdAt }); check();
    }, bg, { beforeCommit: check });
    check(); const now = this.host.now();
    this.options.store.upsert({ ...extra, id, sessionFile: "", kind: "chat", title: input.name ?? "New chat", cwd, createdAt, updatedAt: now,
      ...(input.parentChatId ? { parentChatId: input.parentChatId } : {}), ...(input.parentRelation ? { parentRelation: input.parentRelation } : {}),
      ...(model ? { modelRef: `${model.provider}/${model.id}` } : {}),
      trustedDirectories: grant ? [{ path: grant, access: "read-write" }] : extra.trustedDirectories ?? [],
    });
    await this.reconcileRow(id, check); this.host.changed("chats"); return id;
  }
  /** Both transport acquisition and actual attachment must check the current branch.
   * Only observation can enter an explicitly read-only historical gap. */
  async resolveTarget(id: string, mode: "observe" | "mutate") {
    const row = this.host.require(id), conversation = await this.options.native.conversation(id);
    const identity = rowIdentity(row);
    const historicalReadOnly = await conversation.commit(async tx => {
      if (mode === "observe" && await readableHistoricalGap(tx, conversation.id, id, identity, row.sessionFile)) return true;
      await ready(tx, conversation.id, id, identity);
      await this.reconcileRootAgent(tx, conversation.id);
      return false;
    }, bg);
    return { row, conversation, historicalReadOnly };
  }
  async assertHistoricalMutationAllowed(id: string) {
    const row = this.host.require(id), epoch = this.options.store.productRoleEpoch(id), c = await this.options.native.conversation(id);
    const check = () => { if (rowIdentity(this.host.require(id)) !== rowIdentity(row) || this.options.store.productRoleEpoch(id) !== epoch) throw new Error("Original source identity/role changed"); };
    if (await c.commit(tx => readableHistoricalGap(tx, c.id, id, rowIdentity(row), row.sessionFile), bg, { beforeCommit: check })) throw new AppError("busy", "Historical gap is read-only; explicit fresh start required");
  }
  private async closeComputers(id: string) {
    this.host.computers.closeChat(id);
    await this.host.computers.waitForStops();
  }
  /** Stop only the current turn and chat-owned host work. Queued drafts and reminders survive. */
  async stop(id: string) {
    const { conversation: c } = await this.resolveTarget(id, "mutate");
    this.options.interactions.cancelRequests(id);
    // Do not resolve the public id a second time: a rewind may now own it.
    await cancelCurrent(this.options.native.engine, c);
    const work = await this.options.native.engine.inspect(bg);
    await Promise.all(work.tasks.filter(t => t.record.conversationId === c.id && t.record.kind === this.options.hostOperations.kind).map(async t => { await this.options.native.engine.abortTask(t.record.id, bg); await this.options.native.engine.waitForTask(t.record.id, bg); }));
    await this.closeComputers(id);
  }
  /** Stop active turns, queued inputs, subagents, schedules, notifications, and chat-owned hosts when archiving. */
  async stopArchivedChats(chats: readonly StoredSession[], callerChatId?: string): Promise<void> {
    for (const chat of chats) {
      if (chat.surface) {
        this.host.onChatRetired(chat.id);
        continue;
      }
      const deferConversationAbort = callerChatId === chat.id;
      this.options.interactions.cancelRequests(chat.id);
      await this.options.scheduleView.cancelAll(chat.id, rowIdentity(chat));
      const c = await this.options.native.conversation(chat.id).catch(() => undefined);
      if (c) await this.options.notifications.retire(c.id);
      await this.closeComputers(chat.id);
      this.host.onChatRetired(chat.id);
      await this.options.temporaryTools?.stopChat(chat.id);
      if (c) {
        if (deferConversationAbort) {
          queueMicrotask(() => { void c.abort(bg, { background: true }).catch(() => {}); });
        } else {
          await c.abort(bg, { background: true });
        }
      }
    }
  }
  async deleteSession(id: string) {
    const row = this.host.requireMetadataRow(id);
    if (row.surface) {
      // Unlink only. The provider owns the underlying object; there is no native journal.
      this.options.lifecycle.assertAdmission();
      this.options.store.remove(id);
      this.host.onChatRetired(id);
      this.host.changed("bootstrap", "chats");
      return;
    }
    if (row.kind === "profile" || this.options.store.projects().some(p => p.coordinatorChatId === id)) throw new Error("Main Chat and project coordinators cannot be deleted");
    // A plugin publication must not rebind this chat between its tombstone and its removal.
    await this.options.lifecycle.fresh(async () => {
      const c = await this.options.native.conversation(id);
      // Fence BEFORE cancellation. No new submission, check, page action or approval can enter.
      await c.commit(async tx => { (await ready(tx, c.id, id, rowIdentity(row))).phase = "deleted"; }, bg);
      await this.finishDeletion(row, c);
    }, "delete conversation");
  }
  /** Idempotent cleanup after a committed deletion tombstone; also completes one interrupted by a restart. */
  private async finishDeletion(row: StoredSession, c: Conversation) {
    const id = row.id;
    this.owners.delete(c.id);
    this.options.interactions.cancelRequests(id);
    await this.options.scheduleView.cancelDeleted(id, rowIdentity(row));
    await c.abort(bg, { background: true });
    await this.closeComputers(id);
    await this.options.temporaryTools?.removeChat(id);
    await this.host.retireObservation(id); this.host.forgetActivity(id); this.options.toolPolicies.deleteChatOverrides(id); this.options.store.remove(id); this.host.changed("bootstrap", "chats");
    // Native storage is an append-only audit store; deletion removes product discovery and
    // authorization, not a false promise of secure erasure of backups/history.
  }
  /** Finish deletions a restart interrupted. Call after scheduling resumes: cancellation runs native abort handlers. */
  async completeInterruptedDeletions() {
    for (const id of [...this.interruptedDeletions]) {
      this.interruptedDeletions.delete(id);
      const row = this.options.store.get(id);
      if (!row) continue;
      try { await this.options.lifecycle.track(async () => this.finishDeletion(row, await this.options.native.conversation(id)), "finish deletion"); }
      catch (error) { this.host.diagnostic("storage", `A deleted chat could not be fully removed: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  /** Mark active/queued durable tasks on automation run chats aborted BEFORE runtime.resume()
   * so interrupted runs match their failed status in automation_runs and never resurrect on startup. */
  async abortInterruptedAutomationRuns(): Promise<number> {
    const inspection = await this.options.native.engine.inspect(bg);
    const affected = new Set<string>();
    for (const submission of inspection.submissions) {
      const owner = this.owners.get(submission.conversationId);
      if (!owner || !this.options.automations.isRunChat(owner.publicId)) continue;
      affected.add(owner.publicId);
      await this.options.native.engine.abortSubmission(submission.id, bg, submission.conversationId).catch(() => {});
    }
    for (const item of inspection.tasks) {
      const owner = this.owners.get(item.record.conversationId);
      if (!owner || !this.options.automations.isRunChat(owner.publicId)) continue;
      affected.add(owner.publicId);
      await this.options.native.engine.abortTask(item.record.id, bg).catch(() => {});
    }
    for (const id of affected) this.interruptedAutomations.add(id);
    return affected.size;
  }
  /** Drain any abort handlers for automation runs cancelled during startup after scheduling resumes. */
  async completeInterruptedAutomationRuns(): Promise<void> {
    for (const id of [...this.interruptedAutomations]) {
      this.interruptedAutomations.delete(id);
      if (!this.options.store.get(id)) continue;
      try {
        await this.options.lifecycle.track(async () => {
          const c = await this.options.native.conversation(id);
          await c.abort(bg, { background: true });
        }, "abort interrupted automation");
      } catch (error) {
        this.host.diagnostic("automations", `An interrupted automation run could not be fully aborted: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

/** No history scan or title heuristics. An unknown origin stays foreground. */
export function delegatedBy(entries: readonly EntryRecord[], row: StoredSession): string | undefined {
  const first = entries.find(entry => !isContextEntry(entry));
  if (first?.kind !== "promi.handoff") return undefined;
  const data = first.data;
  if (!data || typeof data !== "object" || Array.isArray(data) || data.author !== "assistant") return undefined;
  const source = data.source;
  if (!source || typeof source !== "object" || Array.isArray(source) || typeof source.chatId !== "string" ||
      !source.chatId || source.chatId === row.id || (row.parentChatId && row.parentChatId !== source.chatId)) return undefined;
  return source.chatId;
}
