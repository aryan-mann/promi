import type { ChatMetadata, CoreStateEnvelope } from "@promi/protocol";

export const selectWaitingChatIds = ({ state }: Extract<CoreStateEnvelope, { section: "activity" }>) =>
  [...new Set(state.interactions.map(interaction => interaction.sessionId))];

/** Background is a presentation choice, never a reason to block a direct open. */
export function isBackground(chat: ChatMetadata): boolean {
  return chat.visibility === "background";
}

/** Reserved even before metadata arrives. A missing link must never fall through to an AI chat. */
export function isSurfaceChatId(id: unknown): id is `v:${string}` {
  return typeof id === "string" && id.startsWith("v:");
}

/** Keep the server's order for Home and for the next chat after archive/delete. */
export function fallbackChats(chats: readonly ChatMetadata[]): ChatMetadata[] {
  return chats.filter(chat => chat.kind === "chat" && !chat.archived && !isBackground(chat));
}

export function activeChats(chats: readonly ChatMetadata[]): ChatMetadata[] {
  return chats
    .filter((chat) => !chat.archived)
    .sort((left, right) => right.lastMessageAt - left.lastMessageAt);
}
