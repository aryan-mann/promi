import type { ChatMetadata } from "@promi/protocol";

export function activeChats(chats: readonly ChatMetadata[]): ChatMetadata[] {
  return chats
    .filter((chat) => !chat.archived)
    .sort((left, right) => right.lastMessageAt - left.lastMessageAt);
}
