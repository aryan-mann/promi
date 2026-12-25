import type { ChatMetadata, Project, ProjectThread } from "@promi/protocol";
import { isBackground } from "./chat-organization.js";
import { isChatSnoozed } from "./chat-snooze.js";
import { nestingRoots } from "./project-navigation.js";

/** Count once per chat, using the same waiting → working → unread priority as its row. */
export function chatRailAttention(
  chats: readonly ChatMetadata[], projects: readonly Project[], threads: readonly ProjectThread[],
  workingIds: readonly string[], waitingIds: readonly string[], now: number,
) {
  const working = new Set(workingIds), waiting = new Set(waitingIds);
  const byProject = new Map(projects.map(project => [project.id, project]));
  const projectByChat = new Map(projects.map(project => [project.coordinatorChatId, project]));
  for (const thread of threads) {
    const project = byProject.get(thread.projectId);
    if (project) projectByChat.set(thread.chatId, project);
  }
  const active = chats.filter(chat => !chat.archived);
  const snoozed = new Set(active.filter(chat => isChatSnoozed(chat, now)).map(chat => chat.id));
  const familyRoots = snoozed.size > 0 ? nestingRoots(active, projects, threads) : new Map<string, string>();
  let needsAction = 0, unread = 0, running = 0;
  for (const chat of active) {
    const project = projectByChat.get(chat.id);
    if (project?.archived) continue;
    const parent = familyRoots.get(chat.id);
    // Snoozing keeps the underlying unread state and running work. Explicit requests
    // for a person are still surfaced, even when the chat was snoozed.
    if (waiting.has(chat.id)) {
      needsAction++;
      continue;
    }
    if (isBackground(chat)) continue;
    if (working.has(chat.id)) running++;
    else if (!snoozed.has(chat.id) && !(parent && snoozed.has(parent)) && !(project && isChatSnoozed(project, now)) &&
      (chat.needsAttention || (chat.unreadCount ?? 0) > 0)) unread++;
  }
  return { needsAction, unread, running, total: needsAction + unread };
}
