import type { AgentChange, PromiRuntime } from "@promi/runtime";
import type { ConversationId, ModelRef, ToolExecutionApi, Tx } from "@promi/runtime/native";
import type { NativeProductOptions } from "../../system/product-tools/domain.js";
import type { NativePublicationQuiescence } from "../../system/product-tools/publication-quiescence-proof.js";
import type { NativeHostOperations } from "../../system/product-tools/host-operations.js";
import type { NativeNotifications } from "../../system/product-tools/notifications.js";
import type { NativeScheduleView } from "../../scheduling/schedule-view.js";
import type { NativePluginCallers } from "../../system/plugins/callers.js";
import type { NativePluginResources } from "../../system/plugins/resources.js";
import type { NativePluginCommandService } from "../../system/plugins/commands.js";
import type { ActivityModelCatalog, ChatActivitySink } from "../observation.js";
import type { NativeResourceSelection } from "../resource-composer.js";

export interface NativePromiServiceOptions extends NativeProductOptions {
  native: PromiRuntime;
  hostOperations: NativeHostOperations;
  notifications: NativeNotifications;
  scheduleView: NativeScheduleView;
  temporaryTools?: { stopChat(chatId: string): Promise<void>; removeChat(chatId: string): Promise<void> };
  defaults: AgentChange;
  pluginCallers?: NativePluginCallers;
  pluginResources?: NativePluginResources;
  pluginCommands?: NativePluginCommandService;
  rebindSelection?: () => (selected: AgentChange["model"]) => AgentChange;
  pluginAgentChange?: (selected: AgentChange["model"]) => AgentChange;
  /** Reconcile model-dependent root callables within the model selection commit. */
  reconcileCallableTools?(tx: Tx, id: ConversationId, model: ModelRef): Promise<void>;
  nativeReset?: boolean;
  timeAwarenessEnabled?(): boolean;
  /** Host-owned classification of an actually failed publication, not execution authority. */
  canRecoverResources?: () => boolean;
  withResourcePublication?(operation: (proof?: NativePublicationQuiescence) => Promise<number>): Promise<number>;
  resourceSelection?: (id: string) => NativeResourceSelection;
  now?: () => number;
  mainChatGreeting?: boolean;
  /** Private staging root of immutable OFFLINE snapshots. This is NOT a live session directory. */
  historySnapshotsDirectory: string;
  /** Bootstrap's native resource publication barrier. It must stop NEW admissions and
   * drain/rebind the global Harness, including delegated/background tasks, before releasing. */
  reloadResources(): Promise<void>;
  /** Start independently owned feature admissions only after the resource publication
   * lease is released. The host must still preserve any independent maintenance pause. */
  afterResourcePublication?(): Promise<void>;
  /** Presentation feeds for opened chats: context usage, Compacted markers and cache-miss notices. */
  activity?: ChatActivitySink;
  /** Context windows and prices for those feeds. */
  models?: ActivityModelCatalog;
}
export type NativeProductActor = Readonly<{ taskId: ToolExecutionApi["taskId"]; conversationId: ConversationId }>;
