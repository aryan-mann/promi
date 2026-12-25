import type * as P from "@promi/protocol";
import { AgentDoc, configure, LiveDoc, type ConversationId, type Tx } from "@promi/runtime/native";
import { AppError } from "../../transport/errors.js";
import { bg, ready, rowIdentity } from "../../system/product-tools/state.js";
import { readableHistoricalGap } from "../historical-gap.js";
import type { NativePromiServiceOptions } from "./options.js";
import type { ChatServicePorts } from "./ports.js";

type ModelHost = Pick<ChatServicePorts, "require" | "changed" | "assertHistoricalMutationAllowed"> & {
  reconcileRootAgent?(tx: Tx, nativeId: ConversationId): Promise<void>;
};
type ModelOptions = Pick<NativePromiServiceOptions, "native" | "store" | "lifecycle" | "modelSettings" | "defaults" | "reconcileCallableTools">;

export class ChatModels {
  constructor(private readonly options: ModelOptions, private readonly host: ModelHost) {}
  async assertNativeScheduleModel(tx: Tx, selected: ConversationId, publicId: string) {
    this.options.lifecycle.assertRetained();
    const row = this.host.require(publicId), agent = await tx.doc(AgentDoc, selected);
    // Validate the native selection, not a replacement inferred from stale metadata.
    const model = agent.model ?? (row.modelRef === undefined ? this.options.defaults.model : undefined);
    if (!model) throw new Error("Choose a model before starting work");
    this.assertSelection({ provider: model.provider, id: model.modelId }, agent.thinkingLevel ?? this.options.defaults.thinkingLevel ?? undefined);
    await this.host.reconcileRootAgent?.(tx, selected);
  }
  assertModel(id: string, ref?: P.ModelRef, effort?: P.ThinkingLevel) {
    const row = this.host.require(id), selected = this.options.modelSettings.resolveChatModel(ref, row.modelRef);
    if (!selected) throw new AppError("invalid_request", "Choose and connect a model in Settings");
    if (!this.options.modelSettings.canUseChatModel(selected, effort)) throw new AppError("invalid_request", "The selected model or effort is unavailable; choose it in Settings");
    return selected;
  }
  assertSelection(ref: P.ModelRef, effort?: P.ThinkingLevel) {
    if (!this.options.modelSettings.canUseChatModel(ref, effort)) throw new Error("Requested model or effort is unavailable; no fallback was selected");
  }
  /** Onboarding fills a missing selection, never replaces a disabled or unavailable one. */
  async inheritChatModel(id: string): Promise<void> {
    const row = this.host.require(id);
    if (row.modelRef !== undefined) return;
    const selected = this.options.modelSettings.chosenModel();
    if (!selected) return;
    const c = await this.options.native.conversation(id);
    const readonly = await c.commit(tx => readableHistoricalGap(tx, c.id, id, rowIdentity(row), row.sessionFile), bg);
    if (readonly) return;
    const agent = await c.agent(bg);
    if (agent.model) return;
    await this.configureChat(id, selected, undefined, () => {}, "default");
  }
  async configureChat(id: string, ref?: P.ModelRef, effort?: P.ThinkingLevel, check: () => void = () => {}, origin: "selection" | "default" = "selection") {
    await this.host.assertHistoricalMutationAllowed(id);
    const row = this.host.require(id), selected = this.assertModel(id, ref, effort);
    const c = await this.options.native.conversation(id);
    let selectedEffort = effort;
    let applied = false;
    const authorize = () => { check(); this.options.lifecycle.assertAdmission(); this.assertModel(id, selected, selectedEffort); };
    await c.commit(async tx => {
      await ready(tx, c.id, id, rowIdentity(row)); authorize();
      const agent = await tx.doc(AgentDoc, c.id);
      if (origin === "default") {
        const live = await tx.doc(LiveDoc, c.id);
        // A concurrent explicit choice or active turn always wins over inheritance.
        if (live.run || agent.model || this.host.require(id).modelRef !== undefined) return;
      }
      // An effort-only edit must not remember a different model when metadata lags the agent.
      if (!ref && (agent.model?.provider !== selected.provider || agent.model.modelId !== selected.id)) {
        throw new AppError("invalid_request", "The chat model changed; choose the model again before changing its effort");
      }
      const model = ref ? { provider: ref.provider, modelId: ref.id } : undefined;
      if (ref && effort === undefined) {
        selectedEffort = this.options.modelSettings.defaultThinkingLevel(ref.provider, ref.id, agent.thinkingLevel ?? undefined);
      }
      authorize();
      await configure(tx, c.id, { ...(model ? { model } : {}), ...(selectedEffort ? { thinkingLevel: selectedEffort } : {}) });
      // Same native configure commit. Root host owns ONLY the callable filter;
      // no full root rebind, modelTools reset, extension/security replacement, or child widening.
      if (model) await this.options.reconcileCallableTools?.(tx, c.id, model);
      authorize(); applied = true;
    }, bg, { beforeCommit: authorize });
    if (!applied) return;
    if (ref) this.options.store.patch(id, { modelRef: `${ref.provider}/${ref.id}` });
    if (origin === "selection") {
      const level = selectedEffort ?? (await c.agent(bg)).thinkingLevel ?? this.options.modelSettings.defaultThinkingLevel(selected.provider, selected.id);
      this.options.modelSettings.rememberModelSelection(selected.provider, selected.id, level);
    }
    this.host.changed("chats");
  }
}
