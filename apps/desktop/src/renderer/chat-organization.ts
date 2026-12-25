import type { ChatMetadata, CoreStateEnvelope } from "@promi/protocol";

export const selectWaitingChatIds = ({ state }: Extract<CoreStateEnvelope, { section: "activity" }>) =>
  [...new Set(state.interactions.map(interaction => interaction.sessionId))];

/** Background is a presentation choice, never a reason to block a direct open. */
export function isBackground(chat: ChatMetadata): boolean {
  return chat.visibility === "background";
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
