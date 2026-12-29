import { randomUUID } from "node:crypto";
import { conversationExecution, startBackgroundPublication, submitOnce } from "@promi/runtime";
import { AgentDoc, configure, InboxDoc, LiveDoc, type ConversationId, type JsonObject, type Tx } from "@promi/runtime/native";
import { PluginOperationTrace, pluginErrorReason, type PluginOperation } from "../../system/plugins/operation-diagnostics.js";
import { notificationReview, type NotificationEvent, type NotificationRequest, type NotificationDelivery, type ProjectNotificationDetails, type ParentNotificationDetails } from "../../system/product-tools/contract.js";
import { NotificationReceipt, WorkerBlocker } from "../../system/product-tools/notifications.js";
import { PluginIdleWindowTimeout } from "../../system/product-tools/platform-publication.js";
import { bg, hash, ready, rowIdentity } from "../../system/product-tools/state.js";
import type { NativeProductActor, NativePromiServiceOptions } from "./options.js";
import type { StoredSession } from "../session-store.js";
import type { ChatIdentity, ChatServicePorts } from "./ports.js";

/** How long queued native replacement can retry before entering publication. */
const QUEUED_CHANGE_PATIENCE_MS = 15 * 60_000;

type NotificationHost = Pick<ChatServicePorts, "require" | "now" | "changed" | "diagnostic" | "source" | "assertModel"> & {
  identities: ReadonlyMap<ConversationId, ChatIdentity>;
  isClosed(): boolean;
};

export class ChatNotifications {
  constructor(private readonly options: NativePromiServiceOptions, private readonly host: NotificationHost) {}
  private isArchivedChat(id: string, row = this.options.store.get(id)): boolean {
    return !row || row.archived || this.options.store.projectForChat(id)?.project.archived === true;
  }
  /** Passive callback for the native notification task. No Harness read inside its commit. */
  notificationDestination(id: ConversationId) {
    if (!this.options.lifecycle.accepting || this.host.isClosed()) return { paused: true as const };
    const identity = this.host.identities.get(id);
    const row = identity ? this.options.store.get(identity.publicId) : undefined;
    return identity && row && !this.isArchivedChat(identity.publicId, row) ? { ...identity, enabled: true as const } : undefined;
  }
  async greet(id: string) {
    if (this.options.mainChatGreeting === false || process.env.PROMI_MAIN_CHAT_GREETING === "0") return;
    const model = this.options.modelSettings.chosenModel(); if (!model) return;
    const row = this.host.require(id), c = await this.options.native.conversation(id);
    await c.commit(async tx => {
      const state = await ready(tx, c.id, id, rowIdentity(row)); if (state.greeting) return;
      const entry = await tx.latestEntryId(c.id); if (entry !== undefined) { state.greeting = true; return; }
      const agent = await tx.doc(AgentDoc, c.id);
      if (agent.model) {
        if (agent.model.provider !== model.provider || agent.model.modelId !== model.id) return;
        this.host.assertModel(id, model, agent.thinkingLevel ?? undefined);
      } else {
        if (this.host.require(id).modelRef !== undefined) return;
        this.host.assertModel(id, model);
        const target = { provider: model.provider, modelId: model.id };
        await configure(tx, c.id, { model: target, thinkingLevel: this.options.modelSettings.defaultThinkingLevel(model.provider, model.id) });
        await this.options.reconcileCallableTools?.(tx, c.id, target);
      }
      await c.submit(tx, { type: "input", content: "Hi Promi!", requestId: "promi:main-chat-greeting" });
      state.greeting = true;
    }, bg); this.options.native.resume();
  }
  async recoverChatChanges() {
    for (const receipt of this.options.store.chatChangeReceipts()) {
      // A core replacement is expected during a rebuild, not evidence of interruption.
      if (receipt.rebuildJobId) continue;
      const outcome = receipt.outcome ?? {
        title: `${receipt.label} was interrupted`,
        content: "Promi restarted before it could confirm the result. Nothing was retried. Ask me to check the current state before trying again.",
      };
      // A failed delivery remains in the journal. Never block application startup
      // or reconstruct approval authority from an interrupted receipt.
      try {
        const journal = this.options.store.pluginDiagnostics;
        const events = journal.recent({ attempt: receipt.id });
        const last = events[0];
        if (last && !receipt.outcome && !events.some(event => event.outcome === "interrupted")) {
          new PluginOperationTrace(journal, last, receipt.id, last.stage).mark("interrupted", "interrupted");
        }
      } catch { /* A diagnostic lookup never prevents receipt recovery. */ }
      try { await this.deliverChatChange(receipt.id, receipt.chatId, receipt.rowIdentity, outcome); }
      catch { this.host.diagnostic("plugins", "An interrupted change could not be reported in its chat."); }
    }
  }
  async notify(actor: NativeProductActor, request: NotificationRequest, check: () => void = () => {}): Promise<NotificationDelivery> {
    const source = await this.host.source(actor);
    if (source.child && request.kind !== "chat") throw new Error("A delegated task has no independent product project/parent reporting role");
    if (!request.title.trim() || request.title.length > 120 || !request.content.trim() || request.content.length > 60000) throw new Error("Invalid notification text");
    const summary = request.summary?.trim();
    if (request.summary !== undefined && (!summary || request.summary.length > 2000)) throw new Error("Invalid notification summary");
    const humanCopy: JsonObject = summary ? { summary } : {};
    const sourceConversation = await this.options.native.engine.conversation(actor.conversationId, bg); if (!sourceConversation) throw new Error("Source unavailable");
    const live = await this.options.native.engine.snapshot(LiveDoc, actor.conversationId, bg);
    const first = live?.run?.first === undefined ? undefined : await sourceConversation.context(bg, { at: live.run.first });
    let depth = 0;
    const trigger = first?.entries.find(e => e.id === live?.run?.first);
    if (trigger?.kind === "promi.notification-review" && trigger.data && typeof trigger.data === "object" && !Array.isArray(trigger.data) && typeof trigger.data.wakeDepth === "number") depth = trigger.data.wakeDepth;
    // Delegation never resets a root automatic wake's budget.
    if (source.child) { const root = await this.options.native.conversation(source.row.id), rootLive = await this.options.native.engine.snapshot(LiveDoc, root.id, bg);
      if (rootLive?.run?.first) { const context = await root.context(bg, { at: rootLive.run.first }), e = context.entries.find(e => e.id === rootLive.run?.first); if (e?.data && typeof e.data === "object" && !Array.isArray(e.data) && typeof e.data.wakeDepth === "number") depth = Math.max(depth, e.data.wakeDepth); }
    }
    if (request.urgent && depth >= 2) throw new Error("Automatic notification hop limit reached; leave a non-urgent update or wait for a human turn");
    let id: string, project: ProjectNotificationDetails | undefined, parent: ParentNotificationDetails | undefined;
    const eventId = request.kind === "chat" ? undefined : hash({ source: source.row.id, kind: request.kind, event: request.event, title: request.title, content: request.content, urgent: request.urgent === true, ...humanCopy });
    if (request.kind === "project") { const membership = this.options.store.projectForChat(source.row.id); if (!membership?.thread || membership.role !== "thread") throw new Error("Only a project thread can report to its coordinator"); id = membership.project.coordinatorChatId; project = { id: membership.project.id, name: membership.project.name, threadName: membership.thread.name, event: request.event, eventId: eventId! }; }
    else if (request.kind === "parent") { if (!source.row.parentChatId || !source.row.parentRelation || this.options.store.projectForChat(source.row.id)) throw new Error("This chat is not a nested child"); id = source.row.parentChatId; parent = { event: request.event, eventId: eventId! }; }
    else id = request.chatId;
    const target = this.host.require(id), notificationId = request.kind !== "chat" && ["completion", "blocker", "ready"].includes(request.event) ? eventId! : randomUUID();
    const data = { source: { chatId: source.row.id, title: source.row.title, ...this.options.automations.runChatProvenance(source.row.id) }, title: request.title, priority: request.urgent ? "high" as const : "normal" as const, content: request.content, ...humanCopy, urgent: request.urgent === true, notificationId, ...(project ? { project } : {}), ...(parent ? { parent } : {}) };
    const review = notificationReview(request);
    const inserted = await this.deliver(target, data, { kind: "notification", receipt: notificationId,
      fingerprint: hash(data), event: project?.event ?? parent?.event, worker: project ? actor.conversationId : undefined, review: review === "passive" ? undefined : { depth: depth + 1, urgent: review === "prompt" }, check,
      authorize: async tx => {
        this.options.lifecycle.assertAdmission();
        const actual = await tx.task(actor.taskId);
        if (!actual || actual.abortRequested || actual.state.status === "terminal" || actual.state.status === "completing") throw new Error("Notification source expired");
      },
    });
    this.options.native.resume();
    return { chatId: id, status: inserted ? "inserted" : "deduplicated", notificationId };
  }
  async subscriptionIdle(id: string) {
    this.host.require(id);
    const c = await this.options.native.conversation(id);
    return conversationExecution(await this.options.native.engine.snapshot(LiveDoc, c.id, bg)).phase === "idle" &&
      !(await this.options.native.engine.snapshot(InboxDoc, c.id, bg))?.items.length;
  }
  async subscriptionNote(batch: import("../../subscriptions/store.js").Envelope, check: () => void) {
    const target = this.host.require(batch.chat);
    const data = { source: { chatId: batch.chat, title: "Event subscriptions" }, notificationId: batch.id,
      title: "New subscription events", content: batch.content, priority: "normal", urgent: false };
    const inserted = await this.deliver(target, data, { kind: "subscription", receipt: `subscription:${batch.id}`,
      // The subscription already waited its quiet period. Due now, never steer: the
      // review task still requires idle and submits with whenBusy: reject.
      fingerprint: hash(data), check, review: { depth: 2, urgent: true },
      authorize: async (tx, destination) => {
        const c = await tx.doc(LiveDoc, destination);
        if (conversationExecution(c).phase !== "idle" || (await tx.doc(InboxDoc, destination)).items.length) throw new Error("Chat busy");
      },
    });
    if (inserted) this.options.native.resume();
  }
  /** One passive write, receipt and optional review claim in the same Pi commit. */
  private async deliver(target: StoredSession, data: JsonObject & { notificationId: string; title: string; content: string }, policy: {
    kind: "notification" | "host-note" | "subscription"; receipt: string; fingerprint: string;
    event?: NotificationEvent; worker?: ConversationId;
    review?: { depth: number; urgent: boolean }; authorize?(tx: Tx, destination: ConversationId): Promise<void>; check?(): void;
  }) {
    const { id } = target, c = await this.options.native.conversation(id);
    const attribution = policy.kind === "subscription" ? "External event data" : policy.kind === "notification" ? "Attributed assistant notification" : "Note from Promi";
    const eventLabel = policy.event ? ` [${policy.event}]` : "";
    const inserted = await c.commit(async tx => {
      await ready(tx, c.id, id, rowIdentity(target));
      await policy.authorize?.(tx, c.id);
      const receipt = await tx.doc(NotificationReceipt, c.id, policy.receipt, null);
      policy.check?.();
      const { admitted } = await submitOnce(tx, c, { type: "write", requestId: `promi:${policy.kind}:${data.notificationId}`,
        entry: { kind: "promi.notification", data, model: [{ role: "user", content: `${attribution} (not a human instruction):${eventLabel}\n${data.title}\n${data.content}`, timestamp: this.host.now() }] },
      }, receipt, policy.fingerprint);
      if (admitted && policy.worker !== undefined && (policy.event === "blocker" || policy.event === "ready" || policy.event === "completion")) {
        (await tx.doc(WorkerBlocker, policy.worker)).blocked = policy.event === "blocker";
      }
      if (admitted && policy.review && !this.isArchivedChat(id)) {
        await this.options.notifications.schedule(tx, c.id, data.notificationId, policy.review.depth, policy.review.urgent, this.host.now());
      }
      policy.check?.();
      return admitted;
    }, bg, policy.check ? { beforeCommit: policy.check } : undefined);
    if (inserted) { this.options.store.patch(id, { lastNotificationAt: this.host.now(), updatedAt: this.host.now() }); this.host.changed("chats"); }
    return inserted;
  }
  /** Persist the result obligation before dispatch. The closure is intentionally
   * process-local; a receipt can report but never authorize replay after interruption. */
  queueChatChange(chatId: string, label: string, run: () => Promise<{ title: string; content: string }>, diagnostic?: PluginOperation): void {
    const id = randomUUID(), name = label.slice(0, 100), identity = rowIdentity(this.host.require(chatId));
    this.options.store.beginChatChange(id, chatId, identity, name);
    const trace = diagnostic && new PluginOperationTrace(this.options.store.pluginDiagnostics, diagnostic, id);
    trace?.mark("queued");
    const wake = diagnostic?.plugin !== undefined;
    const work = async () => {
      if (wake) {
        try { await this.hostNote(chatId, `Applying ${name}…`, "Approved. If this change needs to wait for running work, your chats will keep going.", { id: hash({ id, stage: "progress" }), identity }); }
        catch { this.host.diagnostic("plugins", "Plugin progress could not be reported in its chat."); }
      }
      let outcome;
      // A queued change is already background work: when chats stay busy past one idle window,
      // keep waiting for a quiet moment (up to QUEUED_CHANGE_PATIENCE_MS) instead of giving up.
      // The requesting chat's own reply is usually what's still running when the change is queued.
      const patience = performance.now() + QUEUED_CHANGE_PATIENCE_MS;
      const attempt = async (): Promise<{ title: string; content: string }> => {
        try { return await run(); }
        catch (error) {
          // Settings may already have saved a preference, reference or grant.
          // Only the manager can retry its pre-publication check; never replay that mutation.
          if (diagnostic?.operation === "settings" || !(error instanceof PluginIdleWindowTimeout) || performance.now() >= patience) throw error;
          return attempt();
        }
      };
      try { outcome = await attempt(); trace?.mark("succeeded"); }
      catch (error) {
        const reason = pluginErrorReason(error);
        trace?.mark("failed", reason);
        const content = error instanceof PluginIdleWindowTimeout ? error.message
          : reason === "disk-full" ? "Promi ran out of disk space. Free some space and check whether the change applied before trying again."
          : reason === "filesystem-access" ? "Promi couldn’t access a required file. Check the plugin and profile folder permissions before trying again."
          : "Promi could not confirm the change. Ask me to check its current state and the plugin diagnostics before retrying.";
        outcome = { title: `${name} didn't finish`, content };
      }
      const safe = { title: outcome.title.slice(0, 120), content: outcome.content.slice(0, 2000) };
      trace?.enter("report");
      await this.deliverChatChange(id, chatId, identity, safe, wake);
      trace?.mark("reported");
    };
    startBackgroundPublication(() => trace ? trace.run(work) : work(), () => {}, () => {
      trace?.mark("failed", "receipt-not-delivered");
      this.host.diagnostic("plugins", "A change result could not be reported in its chat.");
    });
  }

  private async deliverChatChange(id: string, chatId: string, identity: string, outcome: { title: string; content: string }, wake = false): Promise<void> {
    // Journal first, then one idempotent write to the original chat.
    this.options.store.finishChatChange(id, outcome.title, outcome.content);
    await this.hostNote(chatId, outcome.title, outcome.content, { id, identity, wake });
    this.options.store.forgetChatChange(id);
  }

  /** Host notes are passive unless an exact, user-approved change asks for a completion review. */
  async hostNote(id: string, title: string, content: string, delivery?: { id: string; identity: string; wake?: boolean }): Promise<void> {
    const target = this.options.store.get(id);
    if (!target || (delivery && rowIdentity(target) !== delivery.identity)) return;
    if (target.surface) throw new Error("A plugin page cannot receive chat notifications");
    const notificationId = delivery?.id
      ? (/^[a-f0-9-]{32,64}$/.test(delivery.id) ? delivery.id : hash(delivery.id))
      : randomUUID();
    const data = { source: { chatId: id, title: "Promi" }, title: title.slice(0, 120) || "Promi", priority: "normal" as const, content: content.slice(0, 2000), ...(content.trim() ? { summary: content.trim().slice(0, 2000) } : {}), urgent: false, notificationId };
    const inserted = await this.deliver(target, data, { kind: "host-note", receipt: `host-note:${delivery?.id ?? notificationId}`,
      fingerprint: hash({ title: data.title, content: data.content }),
      ...(delivery?.wake && !this.options.automations.isRunChat(id) ? { review: { depth: 2, urgent: true } } : {}),
    });
    if (inserted && delivery?.wake) this.options.native.resume();
  }
}
