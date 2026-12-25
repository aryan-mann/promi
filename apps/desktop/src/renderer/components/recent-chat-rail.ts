import type { ChatMetadata, Project, ProjectThread } from "@promi/protocol";

import { fallbackChats } from "../chat-organization.js";
import { isChatSnoozed } from "../chat-snooze.js";

export type RecentChatStatus = "idle" | "running" | "waiting" | "attention";

export const RECENT_CHAT_STATUS_LABELS: Record<RecentChatStatus, string> = {
  idle: "Idle",
  running: "Working",
  waiting: "Waiting for you",
  attention: "Needs attention",
};

/** The chats resource already excludes temporary conversations at the core boundary. */
export function selectRecentChats(
  chats: readonly ChatMetadata[], now: number,
  projects: readonly Pick<Project, "id" | "coordinatorChatId" | "archived" | "snoozedTill">[] = [],
  threads: readonly Pick<ProjectThread, "projectId" | "chatId">[] = [],
): ChatMetadata[] {
  const hiddenProjects = projects.filter((project) => project.archived || isChatSnoozed(project, now));
  const hiddenProjectIds = new Set(hiddenProjects.map((project) => project.id));
  const hiddenChatIds = new Set([
    ...hiddenProjects.map((project) => project.coordinatorChatId),
    ...threads.filter((thread) => hiddenProjectIds.has(thread.projectId)).map((thread) => thread.chatId),
  ]);
  return fallbackChats(chats)
    .filter((chat) => !isChatSnoozed(chat, now) && !hiddenChatIds.has(chat.id))
    .sort((left, right) => right.lastMessageAt - left.lastMessageAt || left.id.localeCompare(right.id))
    .slice(0, 5);
}

export function recentChatStatus({
  waitingForUser,
  running,
  needsAttention,
}: {
  waitingForUser: boolean;
  running: boolean;
  needsAttention: boolean;
}): RecentChatStatus {
  if (waitingForUser) return "waiting";
  if (running) return "running";
  return needsAttention ? "attention" : "idle";
}

export function recentChatAvatar(chat: Pick<ChatMetadata, "emoji" | "title">): string {
  return chat.emoji?.value || Array.from(chat.title.trim())[0]?.toLocaleUpperCase() || "?";
}
