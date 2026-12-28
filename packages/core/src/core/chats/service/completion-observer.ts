import { AsyncResource } from "node:async_hooks";
import { conversationExecution, ConversationDirectory } from "@promi/runtime";
import { AgentDoc, LiveDoc, type CommitPublication, type ConversationId, type ModelRef } from "@promi/runtime/native";
import { bg } from "../../system/product-tools/state.js";
import { CompletionHead, completionPages, migrateCompletions } from "../../system/product-tools/events.js";
import { applyCompletionGap, applyCompletionPage, markNativeViewed } from "../completion-reconciliation.js";
import type { NativePromiServiceOptions } from "./options.js";
import type { ChatIdentity, ChatServicePorts } from "./ports.js";

type CompletionHost = Pick<ChatServicePorts, "require" | "now" | "changed" | "diagnostic"> & {
  identities: ReadonlyMap<ConversationId, ChatIdentity>;
  isClosed(): boolean;
  refreshActivity(publicId: string, conversationId: ConversationId, model: ModelRef | undefined): Promise<void>;
};

/** Serializes commit-derived activity and durable attention reconciliation. */
export class ChatCompletionObserver {
  private readonly hostScope = new AsyncResource("PromiProductService");
  private readonly observation;
  private pendingFullReconcile = false;
  private readonly pendingReconcile = new Set<ConversationId>();
  private reconciling?: Promise<void>;
  private readonly pendingViews = new Map<string, AbortController>();
  constructor(private readonly options: NativePromiServiceOptions, private readonly host: CompletionHost) {
    this.observation = options.native.engine.observeCommits({ advance: publication => this.requestReconcile(this.commitTargets(publication)), end: () => this.requestReconcile("all") });
  }

  /** Product conversations a commit touched, or "all" when the public directory itself changed. */
  private commitTargets(publication: CommitPublication): readonly ConversationId[] | "all" {
    const ids = new Set<ConversationId>();
    for (const change of publication.changes) {
      if (change.type === "document" || change.type === "document.copy") {
        if (change.record.kind === ConversationDirectory.definition.kind) return "all";
        if (change.conversationId !== undefined) ids.add(change.conversationId);
      } else if (change.type === "conversation") ids.add(change.value.id);
      else ids.add(change.value.conversationId);
    }
    return [...ids].filter(id => this.host.identities.has(id));
  }
  requestReconcile(scope: readonly ConversationId[] | "all" = "all") {
    if (this.host.isClosed()) return;
    if (scope === "all") this.pendingFullReconcile = true;
    else for (const id of scope) this.pendingReconcile.add(id);
    if (!this.reconcilePending() || this.reconciling) return;
    this.reconciling = Promise.resolve().then(() => this.hostScope.runInAsyncScope(async () => {
      while (this.reconcilePending() && !this.host.isClosed()) {
        const scoped = this.pendingFullReconcile ? undefined : new Set(this.pendingReconcile);
        this.pendingFullReconcile = false; this.pendingReconcile.clear();
        await this.reconcileEvents(scoped);
      }
    }))
      .catch(() => this.host.diagnostic("native-metadata", "Native work completed but product activity could not be reconciled. Its durable conversation was retained."))
      .finally(() => { this.reconciling = undefined; if (this.reconcilePending() && !this.host.isClosed()) this.requestReconcile([]); });
  }
  private reconcilePending() { return this.pendingFullReconcile || this.pendingReconcile.size > 0; }
  async markSessionViewed(id: string) {
    this.host.require(id);
    this.pendingViews.get(id)?.abort();
    const controller = new AbortController(); this.pendingViews.set(id, controller);
    try {
      const conversation = await this.options.native.conversation(id);
      await markNativeViewed(this.options.native.engine, conversation.id, this.options.store, id, this.host.now(), controller.signal);
      this.host.changed("chats");
    } finally { if (this.pendingViews.get(id) === controller) this.pendingViews.delete(id); }
  }
  /** Reconcile product metadata for the given native conversations, or every chat when omitted (startup). */
  async reconcileEvents(scope?: ReadonlySet<ConversationId>) {
    for (const [conversationId, owner] of [...this.host.identities]) {
      if (scope && !scope.has(conversationId)) continue;
      const row = this.options.store.get(owner.publicId); if (!row) continue;
      const roleEpoch = this.options.store.productRoleEpoch(owner.publicId);
      if (!(await this.options.native.engine.snapshot(CompletionHead, conversationId, bg))?.imported) await this.options.native.engine.commit(tx => migrateCompletions(tx, conversationId), bg);
      const settled = this.options.plugins.observePluginTurn(conversationId);
      const live = await this.options.native.engine.snapshot(LiveDoc, conversationId, bg);
      if (!live?.run) settled();
      const agent = await this.options.native.engine.snapshot(AgentDoc, conversationId, bg);
      // An archived native conversation is not the current public chat. Never
      // copy its old model back over a newly published rewind/replay branch.
      const directory = await this.options.native.engine.snapshot(ConversationDirectory, bg);
      if (directory?.chats.find(item => item.publicId === owner.publicId)?.id !== conversationId ||
          this.host.identities.get(conversationId) !== owner || this.options.store.productRoleEpoch(owner.publicId) !== roleEpoch) continue;
      if (agent?.model && row.modelRef !== `${agent.model.provider}/${agent.model.modelId}`) {
        try { this.options.store.setModelRefAtRoleEpoch(owner.publicId, roleEpoch, `${agent.model.provider}/${agent.model.modelId}`); }
        catch (error) { if (this.options.store.productRoleEpoch(owner.publicId) !== roleEpoch) continue; throw error; }
      }
      this.options.appState.setSessionWorking(owner.publicId, conversationExecution(live).running);
      await this.host.refreshActivity(owner.publicId, conversationId, agent?.model);
      const head = await this.options.native.engine.snapshot(CompletionHead, conversationId, bg);
      if (applyCompletionGap(this.options.store, owner.publicId, head?.unknownBefore)) this.host.changed("chats");
      let diagnosedGap = false;
      if (head?.unknownBefore !== undefined && (this.options.store.get(owner.publicId)?.lastViewedAt ?? 0) < head.unknownBefore) {
        this.host.diagnostic("native-metadata", "Legacy completion history was truncated; unread count is unknown until viewed."); diagnosedGap = true;
      }
      for await (const page of completionPages(this.options.native.engine, conversationId, row.lastCompletedAt ?? 0)) {
        // Re-read product receipts AFTER the await. A view or a concurrent pass may
        // have won while the native page was being loaded. The helper never awaits.
        if (!diagnosedGap && page.unknownBefore !== undefined && (this.options.store.get(owner.publicId)?.lastViewedAt ?? 0) < page.unknownBefore) {
          this.host.diagnostic("native-metadata", "Legacy completion history was truncated; unread count is unknown until viewed."); diagnosedGap = true;
        }
        if (applyCompletionPage(this.options.store, owner.publicId, page)) this.host.changed("chats");
      }
    }
  }
  abortView(id: string) { this.pendingViews.get(id)?.abort(); }
  detachAndDrain() {
    for (const controller of this.pendingViews.values()) controller.abort();
    this.pendingViews.clear();
    this.observation.detach();
    return this.reconciling;
  }
  destroyScope() { this.hostScope.emitDestroy(); }
}
