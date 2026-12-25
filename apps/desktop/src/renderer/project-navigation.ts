import type { ChatMetadata, Project, ProjectThread } from "@promi/protocol";
import { isChatSnoozed } from "./chat-snooze.js";
import { activeChats, isBackground } from "./chat-organization.js";

export const BACKGROUND_SECTION = "Background threads";

export type ProjectSidebarEntry =
  | { kind: "project"; project: Project }
  | { kind: "section"; label: string; count: number }
  | { kind: "chat"; chat: ChatMetadata; nested: true; projectId: string; pinned?: false }
  | { kind: "chat"; chat: ChatMetadata; nested: false; pinned?: true; projectName?: string; parentTitle?: string; inheritedSnoozedTill?: number }
  /** A sub-thread or fork listed beneath the top-level chat it descends from. */
  | { kind: "subthread"; chat: ChatMetadata; parentChatId: string };

/** Each top-level chat's listed sub-threads and forks, oldest first. */
export type ChatFamilies = ReadonlyMap<string, readonly ChatMetadata[]>;

const NO_FAMILIES: ChatFamilies = new Map();

/**
 * Map every nesting chat to the top-level chat it should be listed under: the first ancestor
 * without a nesting parent, so sub-threads of sub-threads stay one visual level deep. Chats in or
 * under a project, and chats whose top-level ancestor is gone, stay standalone.
 */
export function nestingRoots(
  chats: readonly ChatMetadata[],
  projects: readonly Project[],
  threads: readonly ProjectThread[],
): Map<string, string> {
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  const members = new Set([...projects.map((project) => project.coordinatorChatId), ...threads.map((thread) => thread.chatId)]);
  const roots = new Map<string, string>();
  for (const chat of chats) {
    if (!chat.parentRelation || !chat.parentChatId || members.has(chat.id)) continue;
    let root: ChatMetadata | undefined = chat;
    const seen = new Set<string>();
    while (root?.parentRelation && root.parentChatId && !seen.has(root.id)) {
      seen.add(root.id);
      root = byId.get(root.parentChatId);
    }
    if (root && root.id !== chat.id && !seen.has(root.id) && root.kind === "chat" && !members.has(root.id)) {
      roots.set(chat.id, root.id);
    }
  }
  return roots;
}

/** Chats nested under `chatId` at any depth; archiving `chatId` archives them too. */
export function nestedDescendantIds(chats: readonly ChatMetadata[], chatId: string): Set<string> {
  const descendants = new Set<string>();
  const pending = [chatId];
  for (let parent = pending.pop(); parent !== undefined; parent = pending.pop()) {
    for (const chat of chats) {
      if (!chat.parentRelation || chat.parentChatId !== parent || chat.id === chatId || descendants.has(chat.id)) continue;
      descendants.add(chat.id);
      pending.push(chat.id);
    }
  }
  return descendants;
}

export function chatPresentationStatus({
  background,
  working,
  waitingForUser,
  needsAttention,
}: {
  background?: boolean;
  working: boolean;
  waitingForUser: boolean;
  needsAttention: boolean;
}): "working" | "attention" | undefined {
  if (waitingForUser) return "attention";
  if (background) return undefined;
  if (working) return "working";
  return needsAttention ? "attention" : undefined;
}

export type SidebarView = "default" | "activity" | "focus";
const SIX_HOURS = 6 * 60 * 60 * 1_000;
const ONE_DAY = 4 * SIX_HOURS;

export function lastActivity(chat: ChatMetadata): number {
  return Math.max(chat.updatedAt, chat.lastMessageAt, chat.lastCompletedAt ?? 0, chat.createdAt);
}

export function nextFocusExpiry(chats: readonly ChatMetadata[], now: number) {
  let next = Infinity;
  for (const chat of chats) {
    const at = lastActivity(chat);
    const expiry = at + SIX_HOURS >= now ? at + SIX_HOURS : at + ONE_DAY;
    if (expiry >= now) next = Math.min(next, expiry);
  }
  return Number.isFinite(next) ? next : undefined;
}

/** Each visible conversation contributes exactly one row, regardless of pins or nesting.
 * Keep coordinator navigation and actions; workers and forks carry their context inline. */
function activityEntries(chats: readonly ChatMetadata[], projects: readonly Project[], threads: readonly ProjectThread[],
  parents: ReadonlyMap<string, string>, view: "activity" | "focus", now: number,
  working: ReadonlySet<string>, waiting: ReadonlySet<string>): ProjectSidebarEntry[] {
  const coordinators = new Map(projects.map(project => [project.coordinatorChatId, project]));
  const names = new Map(projects.map(project => [project.id, project.name]));
  const owners = new Map(threads.map(thread => [thread.chatId, names.get(thread.projectId)]));
  const cutoff = view === "activity" ? -Infinity : now - (chats.some(chat => lastActivity(chat) >= now - SIX_HOURS) ? SIX_HOURS : ONE_DAY);
  return chats.filter(chat => waiting.has(chat.id) || lastActivity(chat) >= cutoff).map(chat => {
    const status = chatPresentationStatus({ working: working.has(chat.id), waitingForUser: waiting.has(chat.id), needsAttention: chat.needsAttention });
    return { chat, rank: status === "attention" ? 0 : status === "working" ? 1 : 2, at: lastActivity(chat) };
  }).sort((a, b) => a.rank - b.rank || b.at - a.at).map(({ chat }): ProjectSidebarEntry => {
    const project = coordinators.get(chat.id);
    if (project) return { kind: "project", project };
    return { kind: "chat", chat, nested: false, projectName: owners.get(chat.id), parentTitle: parents.get(chat.id) };
  });
}

/** Pin standalone chats at the top; pinned threads also stay in their project. */
export function projectSidebarEntries(
  projects: readonly Project[],
  threads: readonly ProjectThread[],
  visibleChats: readonly ChatMetadata[],
  families: ChatFamilies = NO_FAMILIES,
  backgroundPins: readonly ProjectSidebarEntry[] = [],
): ProjectSidebarEntry[] {
  const visible = new Map(visibleChats.map((chat) => [chat.id, chat]));
  const withChildren = (chat: ChatMetadata): ProjectSidebarEntry[] => (families.get(chat.id) ?? [])
    .map((child) => ({ kind: "subthread" as const, chat: child, parentChatId: chat.id }));
  const familyActivity = (chat: ChatMetadata): number =>
    Math.max(chat.lastMessageAt, ...(families.get(chat.id) ?? []).map((child) => child.lastMessageAt));
  const assigned = new Set<string>();
  const coordinatorIds = new Set(projects.map((project) => project.coordinatorChatId));
  const hiddenProjectMemberIds = new Set(
    projects.filter((project) => project.archived).flatMap((project) => [
      project.coordinatorChatId,
      ...threads.filter((thread) => thread.projectId === project.id).map((thread) => thread.chatId),
    ]),
  );
  const groups = projects.map((project) => {
    const ids = [project.coordinatorChatId, ...threads.filter((thread) => thread.projectId === project.id).map((thread) => thread.chatId)];
    ids.forEach((id) => assigned.add(id));
    return { project, chats: ids.flatMap((id) => {
      const chat = visible.get(id);
      return chat ? [chat] : [];
    }) };
  });
  const result: ProjectSidebarEntry[] = [];
  const pinnedChats = visibleChats.filter((chat) =>
    chat.pinned && !coordinatorIds.has(chat.id) && !hiddenProjectMemberIds.has(chat.id));
  // Like pinned project threads, a pinned sub-thread is also listed under its parent.
  const pinnedChildren = [...families].flatMap(([parentId, children]) => visible.has(parentId)
    ? children.filter((child) => child.pinned).map((child) => ({ child, parentTitle: visible.get(parentId)!.title }))
    : []);
  const pinCount = pinnedChats.length + pinnedChildren.length + backgroundPins.length;
  if (pinCount > 0) {
    result.push(
      { kind: "section", label: "Pinned", count: pinCount },
      ...pinnedChats.flatMap((chat) => [{ kind: "chat" as const, chat, nested: false as const, pinned: true as const }, ...withChildren(chat)]),
      ...pinnedChildren.map(({ child, parentTitle }) => ({ kind: "chat" as const, chat: child, nested: false as const,
        pinned: true as const, parentTitle })),
      ...backgroundPins,
    );
  }
  const visibleGroups = groups.filter(({ project }) => !project.archived);
  if (visibleGroups.length > 0) result.push({ kind: "section", label: "Projects", count: visibleGroups.length });
  for (const { project, chats } of visibleGroups) {
    result.push({ kind: "project", project }, ...chats.filter((chat) => chat.id !== project.coordinatorChatId)
      .map((chat) => ({ kind: "chat" as const, chat, nested: true as const, projectId: project.id })));
  }
  // A chat with sub-threads moves up with their activity, so a working family stays in view.
  const unassigned = visibleChats.filter((chat) => !assigned.has(chat.id) && !chat.pinned)
    .map((chat, index) => ({ chat, index, activity: familyActivity(chat) }))
    .sort((left, right) => right.activity - left.activity || left.index - right.index)
    .map(({ chat }) => chat);
  // Standalone chats always have a heading, including when they are the only section.
  if (unassigned.length > 0) result.push({ kind: "section", label: "Chats", count: unassigned.length });
  result.push(...unassigned.flatMap((chat) => [{ kind: "chat" as const, chat, nested: false as const }, ...withChildren(chat)]));
  return result;
}

/** Partition once before Focus/pinning; Snoozed owns every snoozed project and chat. */
export function organizedSidebarEntries(
  projects: readonly Project[],
  threads: readonly ProjectThread[],
  chats: readonly ChatMetadata[],
  view: SidebarView,
  now = Date.now(),
  working: ReadonlySet<string> = new Set(),
  waiting: ReadonlySet<string> = new Set(),
): ProjectSidebarEntry[] {
  const active = activeChats(chats).filter(chat => chat.kind === "chat");
  const roots = nestingRoots(chats, projects, threads);
  const activeById = new Map(active.map(chat => [chat.id, chat]));
  const projectsById = new Map(projects.map(project => [project.id, project]));
  const owners = new Map(threads.map(thread => [thread.chatId, projectsById.get(thread.projectId)]));
  const requests: ProjectSidebarEntry[] = [];
  const background: ProjectSidebarEntry[] = [];
  const backgroundPins: ProjectSidebarEntry[] = [];
  const snoozedGroups: { until: number; entries: ProjectSidebarEntry[] }[] = [];
  const eligibleChats: ChatMetadata[] = [];
  for (const chat of active) {
    const project = owners.get(chat.id);
    if (project?.archived) continue;
    const root = roots.get(chat.id);
    const parent = root ? activeById.get(root) : undefined;
    const quiet = isBackground(chat);
    // Real interactions sit above every disclosure. Resolving one restores the stored
    // placement without a write, even for an old, pinned or snoozed worker.
    if (quiet && waiting.has(chat.id)) {
      requests.push({ kind: "chat", chat, nested: false, projectName: project?.name, parentTitle: parent?.title });
      continue;
    }
    if (quiet && view !== "default") continue;
    // A snoozed root can itself be absent (flat views or a surfaced request).
    // Its children must not leak into normal placement or lose the inherited deadline.
    if (parent && isBackground(parent) && (view !== "default" || waiting.has(parent.id)) &&
        parent.snoozedTill !== undefined && isChatSnoozed(parent, now) && !isChatSnoozed(chat, now)) {
      snoozedGroups.push({ until: parent.snoozedTill, entries: [
        { kind: "chat", chat, nested: false, parentTitle: parent.title, inheritedSnoozedTill: parent.snoozedTill },
      ] });
      continue;
    }
    if (!quiet || isChatSnoozed(chat, now) || (project && isChatSnoozed(project, now)) || (parent && isChatSnoozed(parent, now))) {
      eligibleChats.push(chat);
      continue;
    }
    const source = parent ?? (chat.parentChatId ? activeById.get(chat.parentChatId) : undefined);
    const row = { kind: "chat", chat, nested: false, projectName: project?.name, parentTitle: source?.title } as const;
    background.push(row);
    if (chat.pinned) backgroundPins.push({ ...row, pinned: true });
  }
  const byId = new Map(eligibleChats.map((chat) => [chat.id, chat]));
  // Sub-threads and forks follow their listed top-level chat; one snoozed on its own goes to Snoozed.
  const parentFor = (chat: ChatMetadata): string | undefined => {
    const root = roots.get(chat.id);
    return root !== undefined && byId.has(root) ? root : undefined;
  };
  const childrenOf = new Map<string, ChatMetadata[]>();
  for (const chat of eligibleChats.toSorted((left, right) => left.createdAt - right.createdAt)) {
    const parent = parentFor(chat);
    if (parent === undefined || isChatSnoozed(chat, now)) continue;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), chat]);
  }
  const snoozedProjects = new Set(projects.filter((project) => !project.archived &&
    isChatSnoozed(project, now)).map((project) => project.id));
  const hiddenMembers = new Set<string>();
  for (const project of projects) {
    if (!project.archived && !snoozedProjects.has(project.id)) continue;
    hiddenMembers.add(project.coordinatorChatId);
    for (const thread of threads) if (thread.projectId === project.id) hiddenMembers.add(thread.chatId);
  }
  const parentTitles = new Map<string, string>();
  const normalChats = eligibleChats.filter(chat => {
    if (hiddenMembers.has(chat.id) || isChatSnoozed(chat, now)) return false;
    const parent = parentFor(chat);
    if (parent === undefined) return true;
    if (view === "default") return false;
    const root = byId.get(parent);
    if (!root || isChatSnoozed(root, now)) return false;
    parentTitles.set(chat.id, root.title);
    return true;
  });
  const normal = view === "default"
    ? projectSidebarEntries(projects.filter(project => !snoozedProjects.has(project.id)), threads, normalChats, childrenOf, backgroundPins)
    : activityEntries(normalChats, projects, threads, parentTitles, view, now, working, waiting);
  if (background.length) normal.push({ kind: "section", label: BACKGROUND_SECTION, count: background.length }, ...background);
  if (requests.length) normal.unshift(...requests);
  for (const project of projects) {
    if (!snoozedProjects.has(project.id) || project.snoozedTill === undefined) continue;
    const entries: ProjectSidebarEntry[] = [{ kind: "project", project }];
    for (const thread of threads) {
      if (thread.projectId !== project.id) continue;
      const chat = byId.get(thread.chatId);
      if (chat) entries.push({ kind: "chat", chat, nested: true, projectId: project.id });
    }
    snoozedGroups.push({ until: project.snoozedTill, entries });
  }
  for (const chat of eligibleChats) {
    if (hiddenMembers.has(chat.id) || !isChatSnoozed(chat, now) || chat.snoozedTill === undefined) continue;
    const project = owners.get(chat.id) ?? projects.find(candidate => candidate.coordinatorChatId === chat.id);
    const parent = roots.get(chat.id);
    const parentTitle = parent === undefined ? undefined : activeById.get(parent)?.title;
    snoozedGroups.push({ until: chat.snoozedTill,
      entries: [{ kind: "chat", chat, nested: false, ...(project ? { projectName: project.name } : {}),
        ...(parentTitle ? { parentTitle } : {}) },
      ...(parent === undefined ? (childrenOf.get(chat.id) ?? []).map((child) => ({ kind: "subthread" as const, chat: child, parentChatId: chat.id })) : [])] });
  }
  // Sort whole groups, not flattened rows; equal deadlines retain their existing relative order.
  snoozedGroups.sort((left, right) => left.until - right.until);
  return snoozedGroups.length > 0
    ? [...normal, { kind: "section", label: "Snoozed", count: snoozedGroups.length }, ...snoozedGroups.flatMap((group) => group.entries)]
    : normal;
}

/** Hide everything beneath a collapsed section label until the next label. */
export function collapseSections(
  entries: readonly ProjectSidebarEntry[],
  collapsed: ReadonlySet<string>,
): ProjectSidebarEntry[] {
  let hiding = false;
  return entries.filter((entry) => {
    if (entry.kind === "section") {
      hiding = collapsed.has(entry.label);
      return true;
    }
    return !hiding;
  });
}

/** Hide threads of collapsed projects, keeping the open chat visible so selection never disappears. */
export function collapseProjectEntries(
  entries: readonly ProjectSidebarEntry[],
  collapsed: ReadonlySet<string>,
  activeChatId: string | undefined,
): { entries: ProjectSidebarEntry[]; hidden: Map<string, ChatMetadata[]> } {
  const hidden = new Map<string, ChatMetadata[]>();
  const visible = entries.filter((entry) => {
    if (entry.kind !== "chat" || !entry.nested || !collapsed.has(entry.projectId)) return true;
    if (entry.chat.id === activeChatId) return true;
    hidden.set(entry.projectId, [...(hidden.get(entry.projectId) ?? []), entry.chat]);
    return false;
  });
  return { entries: visible, hidden };
}

/** Hide sub-threads of collapsed chats, keeping the open chat visible so selection never disappears. */
export function collapseSubthreadEntries(
  entries: readonly ProjectSidebarEntry[],
  collapsed: ReadonlySet<string>,
  activeChatId: string | undefined,
): ProjectSidebarEntry[] {
  return entries.filter((entry) => entry.kind !== "subthread" || !collapsed.has(entry.parentChatId) ||
    entry.chat.id === activeChatId);
}

/** The sub-threads each chat shows beneath it, in order; a chat can be listed in Pinned and Snoozed. */
export function subthreadsByParent(entries: readonly ProjectSidebarEntry[]): Map<string, ChatMetadata[]> {
  const children = new Map<string, ChatMetadata[]>();
  for (const entry of entries) {
    if (entry.kind !== "subthread") continue;
    const listed = children.get(entry.parentChatId) ?? [];
    if (!listed.includes(entry.chat)) listed.push(entry.chat);
    children.set(entry.parentChatId, listed);
  }
  return children;
}

/** Count the threads each project shows beneath it. */
export function projectThreadCounts(entries: readonly ProjectSidebarEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.kind === "chat" && entry.nested) counts.set(entry.projectId, (counts.get(entry.projectId) ?? 0) + 1);
  }
  return counts;
}
