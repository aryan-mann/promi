import { conversationExecution } from "@promi/runtime";
import { hostCommands, slashCommand, type HostCommandName } from "../host-commands.js";
import { randomUUID } from "node:crypto";
import * as P from "@promi/protocol";
import { transcriptEntry } from "./transcript-entry.js";
import { LiveDoc, type Conversation, type SubmissionDraft, type Tx } from "@promi/runtime/native";
import { validateSessionImages } from "../../filesystem/local-images.js";
import { interruptNativeWaits } from "../../scheduling/wait-tools.js";
import { bg, admitProduct, rowIdentity } from "../../system/product-tools/state.js";
import { prepareMessageUiAnswer } from "../../system/product-tools/message-ui.js";
import { productQueue } from "../queue.js";
import { templateMessageText } from "../template-message.js";
import { content } from "./chat-values.js";
import type { NativePromiServiceOptions } from "./options.js";
import type { StoredSession } from "../session-store.js";
import type { ChatServicePorts } from "./ports.js";

type MessageHost = Pick<ChatServicePorts, "require" | "now" | "changed" | "assertHistoricalMutationAllowed" | "assertNativeModel" | "assertModel" | "resolveTarget"> & {
  messageUiRegistry(): ReturnType<NativePromiServiceOptions["plugins"]["messageUiRegistry"]>;
  queueReload(id: string): void;
  updateChat(id: string, input: P.ChatUpdate): Promise<unknown>;
  forkChat(id: string, message: string): Promise<unknown>;
  setChatDisplayMode(id: string, displayMode: P.ChatDisplayMode): void;
};

/** Owns human input admission, including queue serialization and host commands. */
export class ChatMessages {
  constructor(private readonly options: NativePromiServiceOptions, private readonly host: MessageHost) {}
  private admitHuman(row: StoredSession, chat: Conversation, input: SubmissionDraft & { requestId: string }, validate?: (tx: Tx) => Promise<void>) {
    return admitProduct(this.options.native, chat, row.id, rowIdentity(row), input, async tx => {
      await this.host.assertNativeModel(tx, chat.id, row.id);
      await validate?.(tx);
    }, tx => this.options.notifications.consume(tx, chat.id));
  }
  private messageClock(input: P.SessionMessage) {
    return input.timezone && this.options.timeAwarenessEnabled?.()
      ? { entry: { kind: "promi.user-clock", data: { messageTimezone: input.timezone } } } : {};
  }
  async submitSessionMessage(id: string, input: P.SessionMessage, requestId = randomUUID()): Promise<void> {
    input = P.sessionMessageSchema.parse(input); validateSessionImages(input.images);
    this.host.require(id);
    await this.host.assertHistoricalMutationAllowed(id);
    const parsed = slashCommand(input.text);
    const command = parsed && hostCommands(this.options.nativeReset).find(c => c.name === parsed.name);
    // Reload cannot wait for a publication barrier that is waiting on its own lease.
    if (command?.name !== "reload") this.options.lifecycle.assertAdmission();
    if (parsed && command) {
      if (input.images.length) throw new Error("Commands do not accept attachments");
      if (command.name === "reload") return this.host.queueReload(id);
      const name = command.name;
      return this.options.lifecycle.fresh(() => this.dispatchCommand(id, name, parsed.args), "human native command");
    }
    if (parsed && await this.options.pluginCommands?.dispatch(id, parsed, input.images.length > 0)) return;
    return this.options.lifecycle.fresh(async () => {
      const row = this.host.require(id), c = await this.options.native.conversation(id);
      const expansion = this.options.pluginResources?.expand(id, input.text);
      const expanded = expansion && expansion.kind !== "unhandled" ? expansion : undefined;
      if (expanded) input = { ...input, text: expanded.kind === "prompt" ? templateMessageText(expanded) : expanded.text };
      const steer = expanded?.kind === "prompt" && expanded.interrupt && conversationExecution(await this.options.native.engine.snapshot(LiveDoc, c.id, bg)).running;
      const { admitted } = await this.admitHuman(row, c, { type: "input", content: content(input), ...this.messageClock(input), requestId, whenBusy: steer ? "steer" : "followUp" });
      if (!admitted) return;
      // A queued message is for after this reply, so it leaves a running wait alone; only steering cuts it short.
      if (steer) await interruptNativeWaits(this.options.native.engine, c.id);
      this.options.store.patch(id, { updatedAt: this.host.now(), lastMessageAt: this.host.now() }); this.host.changed("chats");
    }, "message admission");
  }
  async steer(id: string, text: string) {
    this.options.lifecycle.assertAdmission(); const row = this.host.require(id), c = await this.options.native.conversation(id);
    await this.admitHuman(row, c, { type: "input", content: text, requestId: randomUUID(), whenBusy: "steer", whenIdle: "reject" });
    await interruptNativeWaits(this.options.native.engine, c.id);
  }
  async interruptSession(id: string, text: string, images: P.SessionImage[] = [], timezone?: string) {
    this.options.lifecycle.assertAdmission(); const row = this.host.require(id), c = await this.options.native.conversation(id), message = P.sessionMessageSchema.parse({ text, images, timezone }); validateSessionImages(message.images);
    // Native steering is accepted BEFORE cancellation; failures never lose the new input.
    await this.admitHuman(row, c, { type: "input", content: content(message), ...this.messageClock(message), requestId: randomUUID(), whenBusy: "steer" });
    await interruptNativeWaits(this.options.native.engine, c.id);
    // Do not abort the generation that must see the steer. Native tool-level cancellation is
    // exposed by Stop; interruptible product host operations are explicitly signal-scoped.
  }
  private async queue(id: string) { const row = this.host.require(id), chat = await this.options.native.conversation(id); return productQueue(this.options.native.engine, chat, id, rowIdentity(row), tx => this.host.assertNativeModel(tx, chat.id, id)); }
  async sendQueuedMessages(id: string, ids: readonly string[]) {
    await this.options.native.serializeQueueSend(id, ids, async selected => (await this.queue(id)).send(selected));
  }
  async editQueuedMessage(id: string, message: string, input: P.QueuedMessageEdit) { return (await this.queue(id)).edit(message, input.text, input.expectedText); }
  async removeQueuedMessage(id: string, message: string) { return (await this.queue(id)).remove(message); }
  async reorderPendingWork(id: string, ids: readonly string[]) { return (await this.queue(id)).reorder(ids); }
  async submitMessageUiAnswer(id: string, input: P.MessageUiAnswer): Promise<P.MessageUiSubmission> {
    this.options.lifecycle.assertAdmission(); const answer = P.messageUiAnswerSchema.parse(input), row = this.host.require(id), chat = await this.options.native.conversation(id);
    const { entry: source, index } = await transcriptEntry(chat, answer.messageId);
    const message = index === 0 ? source?.model?.[0] : undefined;
    if (!source || message?.role !== "assistant" || !["stop", "length", "toolUse"].includes(message.stopReason)) throw new Error("Reply form source is not a completed assistant message in this branch");
    const registry = this.host.messageUiRegistry(), text = message.content.filter(b => b.type === "text").map(b => b.text).join("\n"), prepared = prepareMessageUiAnswer(text, `${chat.id}:${source.id}`, answer, registry), entryId = source.id;
    await this.admitHuman(row, chat, { type: "input", requestId: `form-${prepared.answerId}`, content: prepared.text, whenBusy: "followUp", entry: { kind: "promi.message-ui-answer", data: { answerId: prepared.answerId, uiId: answer.uiId, source: entryId } } }, async tx => {
      if (this.host.messageUiRegistry().revision !== registry.revision || !(await tx.scanEntries({ conversationId: chat.id, minEntryId: entryId, maxEntryId: entryId }, 1)).items.length) throw new Error("The form or conversation changed; reload before replying");
    });
    return { status: "submitted", answerId: prepared.answerId };
  }
  listCommands(id: string): P.AppCommand[] {
    this.host.require(id); return this.options.pluginResources?.commands(id) ?? this.nativeHostCommands(id);
  }
  nativeHostCommands(id: string): P.AppCommand[] {
    this.host.require(id);
    return hostCommands(this.options.nativeReset).map(({name, description}) => ({ name, description, source: "command" }));
  }
  async listCommandCompletions(id: string, command: string, prefix: string): Promise<P.AppCommandCompletion[]> {
    this.host.require(id);
    if (hostCommands(this.options.nativeReset).some(host => host.name === command)) return this.options.pluginResources?.completions(id, command, prefix) ?? [];
    return await this.options.pluginCommands?.complete(id, command, prefix) ?? this.options.pluginResources?.completions(id, command, prefix) ?? [];
  }
  private async dispatchCommand(id: string, command: Exclude<HostCommandName, "reload">, args: string) {
    if (command === "compact" || command === "reset") {
      const { conversation: c } = await this.host.resolveTarget(id, "mutate");
      if (command === "reset") await c.reset(args || undefined, bg);
      else { this.host.assertModel(id); await c.compact(args || undefined, bg); }
    } else if (command === "name") {
      if (!args) throw new Error("Use /name followed by a title");
      await this.host.updateChat(id, { title: args });
    } else if (command === "fork") {
      await this.host.forkChat(id, args);
    } else if (command === "display") {
      const mode = P.chatDisplayModeSchema.safeParse(args);
      if (!mode.success) throw new Error(`Use /display ${P.chatDisplayModeSchema.options.join(" or ")}`);
      this.host.setChatDisplayMode(id, mode.data);
    } else {
      command satisfies never;
    }
  }
}
