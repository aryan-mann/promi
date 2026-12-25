import type { ChatMetadata } from "@promi/protocol";
import { isBackground } from "./chat-organization.js";

export type CompletionTimes = ReadonlyMap<string, number>;

export function completionTimes(chats: readonly ChatMetadata[]): CompletionTimes {
  return new Map(chats.map((chat) => [chat.id, chat.lastCompletedAt ?? 0] as const));
}

export function newlyCompletedChats(
  previous: CompletionTimes,
  chats: readonly ChatMetadata[],
): readonly ChatMetadata[] {
  return chats.filter((chat) =>
    !isBackground(chat) &&
    chat.lastCompletedAt !== undefined &&
    chat.lastCompletedAt > (previous.get(chat.id) ?? chat.lastCompletedAt),
  );
}

export function completionNotificationBody(chat: ChatMetadata): string {
  const description = chat.description?.trim();
  if (!description) return "Promi finished responding.";
  return description.length <= 180 ? description : `${description.slice(0, 179).trimEnd()}…`;
}
