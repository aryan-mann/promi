import type { ChatMetadata, Project, ProjectThread } from "@promi/protocol";
import { fallbackChats } from "./chat-organization.js";

/**
 * New chat reuses a plain chat that has nothing in it yet instead of piling up empty ones.
 * The open chat wins when it qualifies; otherwise the most recently created one does.
 * Chats with tags, a parent, or a project role were made for something, so they are left alone.
 */
export function reusableEmptyChat(
  chats: readonly ChatMetadata[],
  { activeChatId, projects, projectThreads }: {
    activeChatId?: string;
    projects: readonly Pick<Project, "coordinatorChatId">[];
    projectThreads: readonly Pick<ProjectThread, "chatId">[];
  },
): string | undefined {
  const projectChats = new Set([...projects.map((project) => project.coordinatorChatId), ...projectThreads.map((thread) => thread.chatId)]);
  const empty = fallbackChats(chats).filter((chat) => !chat.surface && neverUsed(chat)
    && chat.parentChatId === undefined && chat.tags.length === 0 && !projectChats.has(chat.id));
  if (activeChatId && empty.some((chat) => chat.id === activeChatId)) return activeChatId;
  return empty.reduce<ChatMetadata | undefined>((newest, chat) => !newest || chat.createdAt > newest.createdAt ? chat : newest, undefined)?.id;
}

/**
 * Nothing has been sent or answered. The native core does not keep `messageCount` up to date, so
 * also require no finished reply and no message after the moment the chat was made.
 */
function neverUsed(chat: ChatMetadata): boolean {
  return chat.messageCount === 0 && chat.lastCompletedAt === undefined && chat.lastMessageAt - chat.createdAt < 1_000;
}
