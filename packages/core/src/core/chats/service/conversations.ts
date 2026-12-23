import { measurePerformance } from "../../lifecycle/performance.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type * as P from "@promi/protocol";
import { cancelCurrent, type AgentChange } from "@promi/runtime";
import { AgentDoc, configure, defineDoc, type Conversation, type ConversationId } from "@promi/runtime/native";
import { assertLegacySealed } from "@promi/runtime/history";
import { AppError } from "../../transport/errors.js";
import { assertNativePublicationQuiescence, type NativePublicationQuiescence } from "../../system/product-tools/publication-quiescence-proof.js";
import { bg, ProductChat, hash, ready, rowIdentity } from "../../system/product-tools/state.js";
import { readableHistoricalGap } from "../historical-gap.js";
import { HistoryImports } from "../history-intent.js";
import { SessionStore, type StoredSession } from "../session-store.js";
import type { NativePromiServiceOptions } from "./options.js";
import type { ChatIdentity, ChatServicePorts } from "./ports.js";

const CreationTime = defineDoc<{ at: number }>({ kind: "promi.product-created-at", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({ at: 0 }), checkpointWhen: () => true });

type ConversationHost = Pick<ChatServicePorts, "require" | "now" | "changed" | "diagnostic" | "assertSelection" | "retireObservation" | "computers" | "onChatRetired"> & {
  reconcileEvents(): Promise<void>;
  recoverChatChanges(): Promise<void>;
  requestReconcile(scope: readonly ConversationId[]): void;
  forgetActivity(id: string): void;
};

/** Owns product/native identity binding and the creation and deletion journals. */
export class ChatConversations {
  private readonly owners = new Map<ConversationId, ChatIdentity>();
  private readonly interruptedDeletions = new Set<string>();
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
    for (const row of this.options.store.list()) {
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
    }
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
        const selected = (await tx.doc(AgentDoc, conversation.id)).model;
        // Keep the parent preparing -> ready SAME-transaction host publication.
        // Creation already set its modelTools; forks retain their as-of learned filter.
        await configure(tx, conversation.id, { ...this.options.pluginAgentChange(selected), modelTools: undefined });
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
  /** Called ONLY by the all-drained publication owner. Never widens a child. */
  async rebindNativePluginResources(quiescence?: NativePublicationQuiescence) {
    const check = () => { if (quiescence) assertNativePublicationQuiescence(quiescence, this.options.native); };
    check();
    const selection = this.options.rebindSelection?.() ?? this.options.pluginAgentChange;
    if (!selection) return;
    for (const [nativeId, owner] of [...this.owners]) {
      check();
      const row = this.options.store.get(owner.publicId);
      // A chat deleted or re-branched since it was recorded is no longer a rebind target.
      if (!row || rowIdentity(row) !== owner.identity) { if (this.owners.get(nativeId) === owner) this.owners.delete(nativeId); continue; }
      const c = await this.options.native.conversation(row.id); check();
      if (c.id !== nativeId) { if (this.owners.get(nativeId) === owner) this.owners.delete(nativeId); continue; }
      // During the proven quiet window the registry and root identities are pinned.
      // Pi persists these two selections as ordered names. Equal lists need no write.
      if (quiescence && this.options.rebindSelection) {
        const agent = await measurePerformance("reload.owner.read", () => this.options.native.engine.snapshot(AgentDoc, c.id, bg)); check();
        if (agent) {
          const change = selection(agent.model);
          if (Array.isArray(change.tools) && Array.isArray(change.extensions) &&
            isDeepStrictEqual(agent.tools, change.tools.map(tool => tool.name)) &&
            isDeepStrictEqual(agent.extensions, change.extensions.map(extension => extension.name))) continue;
        }
      }
      await measurePerformance("reload.owner.write", () => c.commit(async tx => {
        check(); await ready(tx, c.id, row.id, rowIdentity(row)); check();
        const selected = (await tx.doc(AgentDoc, c.id)).model;
        // Preserve learned/deferred/model-tool preferences during resource publication.
        await configure(tx, c.id, { ...selection(selected), modelTools: undefined }); check();
        tx.addBeforeCommit(check);
      }, bg, { beforeCommit: check })); check();
    }
  }
  async createStored(input: P.CreateChatOptions & { parentRelation?: P.ChatParentRelation }, extra: Partial<StoredSession> = {}, grant?: string, effort?: P.ThinkingLevel, check: () => void = () => {}) {
    check();
    const id = input.id ?? randomUUID(), cwd = input.cwd ?? this.options.paths.workspaceDir;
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
    const row = this.host.require(id); if (row.kind === "profile" || this.options.store.projects().some(p => p.coordinatorChatId === id)) throw new Error("Main Chat and project coordinators cannot be deleted");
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
}
