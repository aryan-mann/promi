import type { ComponentType } from "react";

import type { ChatRenderMode } from "../chat-render-mode.js";
import { AssistantGroup, type AssistantTurnProps } from "./Message.js";
import { SimpleAssistantTurn, SimplePendingResponse } from "./SimpleAssistantTurn.js";

/** How each render mode draws the same transcript. Add a mode by registering its components here. */
export interface ChatRenderModeDefinition {
  readonly AssistantTurn: ComponentType<AssistantTurnProps>;
  /** Drawn after a sent message until the response's first item exists. */
  readonly PendingResponse: ComponentType | null;
  /** Show the generic first-message placeholder in an empty conversation. */
  readonly emptyPlaceholder: boolean;
  /** Animate bubbles that arrive while the conversation is open. */
  readonly animatesArrivals: boolean;
}

export const CHAT_RENDER_MODES = {
  default: {
    AssistantTurn: AssistantGroup,
    PendingResponse: null,
    emptyPlaceholder: true,
    animatesArrivals: false,
  },
  simple: {
    AssistantTurn: SimpleAssistantTurn,
    PendingResponse: SimplePendingResponse,
    emptyPlaceholder: false,
    animatesArrivals: true,
  },
} as const satisfies Record<ChatRenderMode, ChatRenderModeDefinition>;
