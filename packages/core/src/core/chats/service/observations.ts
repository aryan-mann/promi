import { measurePerformance } from "../../lifecycle/performance.js";
import type * as P from "@promi/protocol";
import type { ConversationId, ModelRef } from "@promi/runtime/native";
import { AppError } from "../../transport/errors.js";
import type { SessionPresentation } from "../../transport/session-presentation.js";
import { bg } from "../../system/product-tools/state.js";
import { NativeChatActivity, NativeChatObservation } from "../observation.js";
import type { ChatLease } from "../runtime.js";
import type { NativePromiServiceOptions } from "./options.js";
import type { ChatIdentity, ChatServicePorts } from "./ports.js";

type ObservationHost = Pick<ChatServicePorts, "require" | "resolveTarget" | "diagnostic" | "onChatRetired"> & {
  identities: ReadonlyMap<ConversationId, ChatIdentity>;
  inheritChatModel(id: string): Promise<void>;
  greet(id: string): Promise<void>;
  submitSessionMessage(id: string, input: P.SessionMessage): Promise<void>;
  steer(id: string, text: string): Promise<void>;
  stop(id: string): Promise<void>;
  configureChat(id: string, ref?: P.ModelRef, effort?: P.ThinkingLevel): Promise<void>;
  onChatObservationDisposed(id: string): void;
};

/** Shares an observer among leases without widening presentation or command authority. */
export class ChatObservations {
  private readonly observations = new Map<string, { opening: Promise<NativeChatObservation>; leases: number }>();
  private readonly activity: NativeChatActivity | undefined;
  constructor(private readonly options: NativePromiServiceOptions, private readonly host: ObservationHost) {
    this.activity = options.activity ? new NativeChatActivity(options.activity, options.models) : undefined;
  }
  get size() { return this.observations.size; }
  keys() { return this.observations.keys(); }
  has(id: string) { return this.observations.has(id); }

  async openSession(id: string): Promise<ChatLease<NativeChatObservation>> {
    if (!this.options.lifecycle.accepting) await this.options.lifecycle.waitForObservation();
    return this.options.lifecycle.fresh(async () => {
      const { row, conversation, historicalReadOnly } = await this.host.resolveTarget(id, "observe");
      if (!historicalReadOnly) await this.host.inheritChatModel(id);
      let record = this.observations.get(id);
      if (!record) {
        record = { leases: 0, opening: measurePerformance("chat.watch", () => conversation.watch(bg, { min: 80, max: 160 })).then(watch => new NativeChatObservation(id, watch, () => this.host.require(id), {
          submit: async (id, message, presentation) => { presentation?.assertCurrent(); await this.host.submitSessionMessage(id, message); },
          steer: (id, text) => this.host.steer(id, text), stop: id => this.host.stop(id), configure: (id, ref, effort) => this.host.configureChat(id, ref, effort),
        }, historicalReadOnly)) };
        this.observations.set(id, record);
        const captured = record;
        void captured.opening.then(runtime => runtime.closed.then(() => {
          if (this.observations.get(id) !== captured) return;
          this.observations.delete(id);
          this.host.onChatObservationDisposed(id);
        }), () => {});
      }
      record.leases++;
      let runtime;
      try { runtime = await record.opening; }
      catch (error) { record.leases--; if (this.observations.get(id) === record) this.observations.delete(id); throw error; }
      if (!historicalReadOnly && row.kind === "profile") void this.host.greet(id).catch(() => this.host.diagnostic("main-chat", "The opening message could not be admitted. Choose a model and reopen Main Chat."));
      if (this.host.identities.has(conversation.id)) void this.refreshActivity(id, conversation.id, undefined, true).catch(() => {});
      let released = false; const captured = record;
      return { runtime, release: async () => {
        if (released) return; released = true; captured.leases--;
        if (!captured.leases && this.observations.get(id) === captured) { this.observations.delete(id); this.host.onChatObservationDisposed(id); await runtime.dispose(); }
      } };
    }, "observe conversation");
  }
  captureNativePresentation(runtime: NativeChatObservation, presentation?: SessionPresentation) {
    // Capture runs BEFORE PresentationController publishes the new attachment.
    // It is not command authority: actual mutations validate their current capability.
    if (runtime.isDisposed || (presentation && presentation.sessionId !== runtime.sessionId)) throw new AppError("invalid_request", "Conversation observation does not match its view");
    this.host.require(runtime.sessionId);
  }
  /** Opened chats keep their activity feed until deleted, so peeks keep showing context usage. */
  async refreshActivity(publicId: string, conversationId: ConversationId, model: ModelRef | undefined, track = false) {
    if (!this.activity || (!track && !this.activity.tracked(publicId))) return;
    try {
      const conversation = await this.options.native.conversation(publicId);
      if (conversation.id !== conversationId) return;
      await this.activity.update(publicId, conversation, model ?? (await conversation.agent(bg)).model, track);
    } catch { /* Presentation only; the next commit retries. */ }
  }
  forgetActivity(publicId: string) { this.activity?.forget(publicId); }
  async retireObservation(id: string) {
    const record = this.observations.get(id);
    this.observations.delete(id);
    this.host.onChatRetired(id);
    if (record) await (await record.opening).dispose();
  }
}
