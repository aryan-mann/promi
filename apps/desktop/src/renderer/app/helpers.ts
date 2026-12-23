import type {
  AppInteraction,
  ConversationMarker,
  CoreConnection,
  InterruptibleOperation,
  Project,
  TransientNotice,
} from "@promi/protocol";

export type HistoryMode = "push" | "replace";
export type AppPage = "settings" | "automations" | "project" | "onboard" | "chat";
export type NavigateToChat = (chat: string, historyMode?: HistoryMode) => Promise<void>;

const RECONNECT_BASE_MS = 300;
const RECONNECT_MAX_MS = 5_000;

export const EMPTY_INTERACTIONS: readonly AppInteraction[] = [];
export const EMPTY_OPERATIONS: readonly InterruptibleOperation[] = [];
export const EMPTY_CONVERSATION_MARKERS: readonly ConversationMarker[] = [];
export const EMPTY_NOTICES: readonly TransientNotice[] = [];
export const EMPTY_PROJECTS: readonly Project[] = [];

export function sameCoreConnection(left: CoreConnection, right: CoreConnection): boolean {
  return (
    left.serverId === right.serverId &&
    left.webSocketUrl === right.webSocketUrl &&
    left.httpOrigin === right.httpOrigin &&
    left.token === right.token
  );
}

export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
}

export function isProtocolDisconnectNotice(message: string): boolean {
  return message === "Byte transport closed" || message === "Pi client is disconnected";
}
