import type {
  ChatMetadata,
  Project,
  ProjectThread,
  CoreChatState,
  CoreStateEnvelope,
} from "@promi/protocol";
import { createProject, createProjectThread, moveProjectUp as moveProjectUpRequest, setProjectArchived } from "@promi/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive, ArrowUp, ChevronDown, CircleAlert, Clock3, Ellipsis, FolderPlus, Pin, Plus,
  Mail, MessageSquarePlus, Pencil, Trash2,
} from "lucide-react";
import { memo, type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";

import { isBackground, selectWaitingChatIds } from "../chat-organization.js";
import { isChatSnoozed, scheduleSnoozeExpiry } from "../chat-snooze.js";
import { SnoozeActionsProvider, SnoozeError, SnoozeMenu } from "./SnoozeActions.js";
import { ChatActionRow, ChatActionSheet, ChatActionTile } from "./ChatActionSheet.js";
import { SnoozeTime, snoozedUntilLabel } from "./SnoozeTime.js";
import {
  BACKGROUND_SECTION, collapseProjectEntries, collapseSections, collapseSubthreadEntries, organizedSidebarEntries, projectThreadCounts,
  chatPresentationStatus, lastActivity, nextFocusExpiry, subthreadsByParent,
} from "../project-navigation.js";
import type { ThreadState } from "../project-thread-state.js";
import { activityStateOptions, chatStateOptions, invalidateCoreState, useCoreConnection } from "../app-state-query.js";
import { SidebarViewPicker, readSidebarView, saveSidebarView } from "./SidebarViewPicker.js";
import { PeekHeaderActions, useInPeek } from "./PeekIsland.js";
import { Button } from "./ui/button.js";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from "./ui/context-menu.js";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";
import { ChatEmoji } from "./ChatEmoji.js";
import { ChatVisibilityAction } from "./ChatVisibilityAction.js";
import { ChatPeek } from "./ChatPeek.js";
import { ProjectThreadRing } from "./ProjectThreadRing.js";
import { Input } from "./ui/input.js";
import { useCloseMobileSidebar } from "./Sidebar.js";
import { AgentMark } from "./AgentMark.js";

interface ChatListProps {
  /** Pinned content shown above every section, such as the Main Chat entry. */
  header?: ReactNode;
  newChatAction?: ReactNode;
  /** Suppress the empty-state prompt while initial chats have not arrived yet. */
  loading?: boolean;
  chats: readonly ChatMetadata[];
  projects: readonly Project[];
  projectThreads: readonly ProjectThread[];
  activeProjectId: string | undefined;
  onOpenProject: (projectId: string) => void;
  activeChatId: string | undefined;
  onSelect: (chatId: string) => void;
  onRename: (chatId: string, title: string) => void;
  onMarkUnread: (chatId: string) => void;
  onSetPinned: (chatId: string, pinned: boolean) => void;
  onArchive: (chatId: string) => void;
  onDelete: (chatId: string) => void;
}

type EditDialog =
  | { kind: "rename"; chat: ChatMetadata }
  | { kind: "delete"; chat: ChatMetadata };

const EMPTY_WORKING_SESSION_IDS: string[] = [];
const EMPTY_WAITING_SESSION_IDS: string[] = [];
const EXPANDED_SECTION_KEYS = new Map([
  ["Snoozed", "promi-snoozed-expanded"],
  [BACKGROUND_SECTION, "promi-background-threads-expanded"],
]);
const COLLAPSED_PROJECTS_STORAGE_KEY = "promi-collapsed-projects";
const COLLAPSED_SECTIONS_STORAGE_KEY = "promi-collapsed-sidebar-sections";
const COLLAPSED_PARENT_CHATS_STORAGE_KEY = "promi-collapsed-parent-chats";

function readStoredIds(key: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function toggleStoredId(key: string, current: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(current);
  if (!next.delete(id)) next.add(id);
  localStorage.setItem(key, JSON.stringify([...next]));
  return next;
}

const selectChatListState = (
  envelope: Extract<CoreStateEnvelope, { section: "chats" }>,
): Pick<CoreChatState, "workingSessionIds"> => ({
  workingSessionIds: envelope.state.workingSessionIds,
});

/** The most urgent state among a collapsed chat's hidden sub-threads; the open one stays listed. */
export function hiddenSubthreadStatus(
  children: readonly ChatMetadata[],
  working: ReadonlySet<string>,
  waiting: ReadonlySet<string>,
  activeChatId: string | undefined,
): "working" | "attention" | undefined {
  const statuses = children.filter((child) => child.id !== activeChatId).map((child) => chatPresentationStatus({
    background: isBackground(child),
    working: working.has(child.id),
    waitingForUser: waiting.has(child.id),
    needsAttention: child.needsAttention,
  }));
  return statuses.includes("attention") ? "attention" : statuses.includes("working") ? "working" : undefined;
}

function relativeTime(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function chatMeta(lastMessageAt: number): string {
  return relativeTime(lastMessageAt);
}

const PROJECT_COLOR_COUNT = 6;

export function projectColorIndex(projectId: string): number {
  let hash = 0;
  for (const character of projectId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash % PROJECT_COLOR_COUNT;
}

export function ChatSidebarHeader({ onNewProject, children }: { onNewProject(): void; children?: ReactNode }) {
  const inPeek = useInPeek();
  const actions = <>
    <Button type="button" variant="ghost" size="icon-sm" title="New project" aria-label="New project" onClick={onNewProject}>
      <FolderPlus aria-hidden="true" />
    </Button>
    {children}
  </>;
  // In a peek, the peek's own header already says "Chats"; only the actions move up there.
  if (inPeek) return <PeekHeaderActions>{actions}</PeekHeaderActions>;
  return <header className="sidebar-head" data-semantic-id="chat-sidebar-header" data-testid="chat-sidebar-header">
    <h2>Chats</h2>
    <div className="sidebar-head-actions" data-semantic-id="chat-sidebar-creation-actions">{actions}</div>
  </header>;
}

export const ChatList = memo(function ChatList({
  header,
  newChatAction,
  loading = false,
  chats,
  projects,
  projectThreads,
  activeProjectId,
  onOpenProject,
  activeChatId,
  onSelect,
  onRename,
  onMarkUnread,
  onSetPinned,
  onArchive,
  onDelete,
}: ChatListProps) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const closeMobileSidebar = useCloseMobileSidebar();
  const selectChat = (id: string) => {
    closeMobileSidebar();
    onSelect(id);
  };
  const { data: chatListState } = useQuery({
    ...chatStateOptions(connection),
    select: selectChatListState,
  });
  const { data: waitingSessionIds = EMPTY_WAITING_SESSION_IDS } = useQuery({
    ...activityStateOptions(connection),
    select: selectWaitingChatIds,
  });
  const workingSessionIds = chatListState?.workingSessionIds ?? EMPTY_WORKING_SESSION_IDS;
  const [dialog, setDialog] = useState<EditDialog>();
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [creatingThreadProjectId, setCreatingThreadProjectId] = useState<string>();
  const [threadError, setThreadError] = useState<string>();
  const [projectName, setProjectName] = useState("");
  const [projectInstructions, setProjectInstructions] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [projectError, setProjectError] = useState<string>();
  const [projectActionError, setProjectActionError] = useState<string>();
  const [view, setView] = useState(readSidebarView);
  const [clock, setClock] = useState(() => Date.now());
  const snoozeNow = Math.max(clock, Date.now());
  // Refresh at a boundary even if no chat event arrives while the sidebar is open.
  useEffect(() => scheduleSnoozeExpiry([...chats, ...projects], () => setClock(Date.now())), [chats, projects, clock]);
  useEffect(() => {
    if (view !== "focus") return;
    const now = Date.now(), expiry = nextFocusExpiry(chats, now);
    if (expiry === undefined) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.min(expiry - now + 1, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [view, chats, clock]);
  const [collapsedProjects, setCollapsedProjects] = useState(() => readStoredIds(COLLAPSED_PROJECTS_STORAGE_KEY));
  const [collapsedSections, setCollapsedSections] = useState(() => {
    const stored = readStoredIds(COLLAPSED_SECTIONS_STORAGE_KEY);
    for (const [label, key] of EXPANDED_SECTION_KEYS) {
      if (localStorage.getItem(key) === "true") stored.delete(label);
      else stored.add(label);
    }
    return stored;
  });
  const [collapsedParents, setCollapsedParents] = useState(() => readStoredIds(COLLAPSED_PARENT_CHATS_STORAGE_KEY));
  const toggleParentCollapsed = (chatId: string): void => {
    setCollapsedParents((current) => toggleStoredId(COLLAPSED_PARENT_CHATS_STORAGE_KEY, current, chatId));
  };
  const toggleProjectCollapsed = (projectId: string): void => {
    setCollapsedProjects((current) => toggleStoredId(COLLAPSED_PROJECTS_STORAGE_KEY, current, projectId));
  };
  const toggleSectionCollapsed = (label: string): void => {
    const expandedKey = EXPANDED_SECTION_KEYS.get(label);
    if (expandedKey) localStorage.setItem(expandedKey, String(collapsedSections.has(label)));
    setCollapsedSections((current) => toggleStoredId(COLLAPSED_SECTIONS_STORAGE_KEY, current, label));
  };
  const [mobileActionsProject, setMobileActionsProject] = useState<Project>();
  const [mobileActionsChat, setMobileActionsChat] = useState<ChatMetadata>();
  const [renameDraft, setRenameDraft] = useState("");
  const workingSessions = useMemo(
    () => new Set(workingSessionIds),
    [workingSessionIds],
  );
  const waitingSessions = useMemo(
    () => new Set(waitingSessionIds),
    [waitingSessionIds],
  );
  const allSidebarEntries = useMemo(
    () => organizedSidebarEntries(projects, projectThreads, chats, view, snoozeNow, workingSessions, waitingSessions),
    [projects, projectThreads, chats, view, snoozeNow, workingSessions, waitingSessions],
  );
  const threadCounts = useMemo(() => projectThreadCounts(allSidebarEntries), [allSidebarEntries]);
  const subthreads = useMemo(() => subthreadsByParent(allSidebarEntries), [allSidebarEntries]);
  const firstActiveProjectId = projects.find((project) => !project.archived && !isChatSnoozed(project, snoozeNow))?.id;
  // Quiet background work contributes no segments, even hidden ones. A request
  // for input still lights the ring as well as its own row above the sections.
  const projectThreadStates = useMemo(() => {
    const listed = new Set(allSidebarEntries.flatMap((entry) => entry.kind === "chat" && entry.nested ? [entry.chat.id] : []));
    const byId = new Map(chats.map((chat) => [chat.id, chat]));
    const states = new Map<string, ThreadState[]>();
    for (const thread of projectThreads) {
      const chat = byId.get(thread.chatId);
      if (!chat || chat.archived || (isBackground(chat) && !waitingSessions.has(chat.id))) continue;
      const status = listed.has(chat.id) || view !== "default" || waitingSessions.has(chat.id)
        ? chatPresentationStatus({
          working: workingSessions.has(chat.id),
          waitingForUser: waitingSessions.has(chat.id),
          needsAttention: chat.needsAttention,
        }) ?? "idle"
        : "hidden";
      states.set(thread.projectId, [...(states.get(thread.projectId) ?? []), status]);
    }
    return states;
  }, [allSidebarEntries, chats, projectThreads, workingSessions, waitingSessions, view]);
  const sidebarEntries = useMemo(
    () => collapseSubthreadEntries(
      collapseProjectEntries(collapseSections(allSidebarEntries, collapsedSections), collapsedProjects, activeChatId).entries,
      collapsedParents, activeChatId,
    ),
    [allSidebarEntries, collapsedSections, collapsedProjects, collapsedParents, activeChatId],
  );
  const submitProject = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!connection || !projectName.trim() || creatingProject) return;
    setCreatingProject(true);
    setProjectError(undefined);
    try {
      const project = await createProject(connection, { name: projectName.trim(), instructions: projectInstructions });
      await invalidateCoreState(queryClient, connection, "bootstrap");
      await invalidateCoreState(queryClient, connection, "chats");
      setProjectDialogOpen(false);
      setProjectName("");
      setProjectInstructions("");
      closeMobileSidebar();
      onOpenProject(project.id);
    } catch (cause) {
      setProjectError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreatingProject(false);
    }
  };
  const moveProjectUp = async (projectId: string): Promise<void> => {
    if (!connection) return;
    setProjectActionError(undefined);
    try {
      await moveProjectUpRequest(connection, projectId);
      await invalidateCoreState(queryClient, connection, "bootstrap");
    } catch (cause) {
      setProjectActionError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const archiveProject = async (projectId: string): Promise<void> => {
    if (!connection) return;
    setProjectActionError(undefined);
    try {
      await setProjectArchived(connection, projectId, true);
      await invalidateCoreState(queryClient, connection, "bootstrap");
    } catch (cause) {
      setProjectActionError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const startProjectThread = async (projectId: string): Promise<void> => {
    if (!connection || creatingThreadProjectId) return;
    setCreatingThreadProjectId(projectId);
    setThreadError(undefined);
    try {
      const thread = await createProjectThread(connection, projectId, {
        name: `thread-${crypto.randomUUID()}`,
        title: "New thread",
        goal: "",
        autostart: false,
      });
      await invalidateCoreState(queryClient, connection, "bootstrap", "chats");
      selectChat(thread.chatId);
    } catch (cause) {
      setThreadError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreatingThreadProjectId(undefined);
    }
  };
  const openDialog = (next: EditDialog): void => {
    setDialog(next);
    if (next.kind === "rename") setRenameDraft(next.chat.title);
  };

  const submitDialog = (event: FormEvent): void => {
    event.preventDefault();
    if (!dialog) return;
    if (dialog.kind === "rename") {
      const title = renameDraft.trim();
      if (!title) return;
      onRename(dialog.chat.id, title);
    } else {
      onDelete(dialog.chat.id);
    }
    setDialog(undefined);
  };

  return (
    <SnoozeActionsProvider onComplete={() => { setMobileActionsChat(undefined); setMobileActionsProject(undefined); }}>
    <nav className="sidebar" aria-label="Chats" data-semantic-id="chat-sidebar" data-testid="chat-sidebar">
      <ChatSidebarHeader onNewProject={() => setProjectDialogOpen(true)}>{newChatAction}</ChatSidebarHeader>

      <div className="chat-list" data-semantic-id="chat-navigation-list" data-testid="chat-navigation-list">
        {header}
        <SnoozeError />
        {projectActionError ? <p className="sidebar-empty" role="alert">{projectActionError}</p> : null}
        {threadError ? <p className="sidebar-empty" role="alert">Could not start thread: {threadError}</p> : null}
        {!loading && sidebarEntries.length === 0 ? (
          <li>
            <p className="sidebar-empty">
              {view === "focus"
                ? "No activity in the last 24 hours. Switch to Activity to see older chats."
                : "Start a new chat with the + button."}
            </p>
          </li>
        ) : null}
        {sidebarEntries.map((entry) => {
          if (entry.kind === "section") {
            const sectionCollapsed = collapsedSections.has(entry.label);
            return <h3 className="sidebar-section-label" data-semantic-id="chat-section-label" key={`section:${entry.label}`}>
              <Button unstyled type="button" aria-expanded={!sectionCollapsed} data-collapsed={sectionCollapsed || undefined}
                aria-label={`${sectionCollapsed ? "Show" : "Hide"} ${entry.label.toLowerCase()} (${entry.count})`}
                onClick={() => toggleSectionCollapsed(entry.label)}>
                {`${entry.label} (${entry.count})`}<ChevronDown aria-hidden="true" />
              </Button>
            </h3>;
          }
          if (entry.kind === "project") {
            const coordinator = chats.find((chat) => chat.id === entry.project.coordinatorChatId);
            const collapsed = collapsedProjects.has(entry.project.id);
            const threadCount = threadCounts.get(entry.project.id) ?? 0;
            const threadStates = projectThreadStates.get(entry.project.id) ?? [];
            // The ring's segments are the threads; its kite is the project chat itself.
            const status = coordinator && chatPresentationStatus({
              working: workingSessions.has(coordinator.id),
              waitingForUser: waitingSessions.has(coordinator.id),
              needsAttention: coordinator.needsAttention,
            });
            return <div className="project-sidebar-group" data-project-color={projectColorIndex(entry.project.id)} data-collapsed={collapsed || undefined} key={entry.project.id}>
              <ContextMenu>
                <ContextMenuTrigger render={
                  <Button unstyled type="button" className={activeProjectId === entry.project.id ? "project-sidebar-row active" : "project-sidebar-row"}
                    aria-current={activeProjectId === entry.project.id ? "page" : undefined}
                    data-semantic-id="project-navigation-row" data-testid="project-navigation-row" data-kind="project" data-status={status}
                    onClick={() => { closeMobileSidebar(); onOpenProject(entry.project.id); }} />
                }>
                  <ProjectThreadRing states={threadStates} orchestrator={status ?? "idle"} />
                  <span className="project-sidebar-label"><strong>{entry.project.name}</strong></span>
                  {isChatSnoozed(entry.project, snoozeNow) && entry.project.snoozedTill !== undefined ? <>
                    <span className="chat-snoozed" role="img" aria-label={snoozedUntilLabel(entry.project.snoozedTill)}
                      title={snoozedUntilLabel(entry.project.snoozedTill)}><Clock3 aria-hidden="true" /></span>
                    <SnoozeTime snoozedTill={entry.project.snoozedTill} />
                  </> : view !== "default" && coordinator ? <span className="chat-meta">{chatMeta(lastActivity(coordinator))}</span> : null}
                </ContextMenuTrigger>
                <ContextMenuContent className="w-48">
                  <SnoozeMenu target={{ ...entry.project, kind: "project" }} />
                  <ContextMenuItem disabled={!connection || entry.project.id === firstActiveProjectId}
                    onClick={() => void moveProjectUp(entry.project.id)}><ArrowUp />Move up</ContextMenuItem>
                  <ContextMenuItem disabled={!connection || Boolean(creatingThreadProjectId)} onClick={() => void startProjectThread(entry.project.id)}><MessageSquarePlus />{creatingThreadProjectId === entry.project.id ? "Creating thread…" : "Start a new thread"}</ContextMenuItem>
                  <ContextMenuItem disabled={!connection} onClick={() => void archiveProject(entry.project.id)}><Archive />Archive project</ContextMenuItem>
                  {coordinator ? <>
                    <ContextMenuSeparator />
                    <ContextMenuItem disabled={coordinator.needsAttention || coordinator.lastCompletedAt === undefined}
                      onClick={() => onMarkUnread(coordinator.id)}><Mail />Mark as unread</ContextMenuItem>
                  </> : null}
                </ContextMenuContent>
              </ContextMenu>
              <Button type="button" variant="ghost" size="icon-sm" className="mobile-chat-actions-trigger"
                aria-label={`Actions for ${entry.project.name}`} aria-haspopup="dialog"
                aria-expanded={mobileActionsProject?.id === entry.project.id}
                onClick={() => setMobileActionsProject(entry.project)}><Ellipsis aria-hidden="true" /></Button>
              {threadCount > 0 ? <Button type="button" variant="ghost" size="icon-sm" className="project-collapse-toggle"
                aria-expanded={!collapsed} aria-label={`${collapsed ? "Show" : "Hide"} ${entry.project.name} threads`}
                title={collapsed ? "Show threads" : "Hide threads"}
                onClick={() => toggleProjectCollapsed(entry.project.id)}><ChevronDown aria-hidden="true" /></Button> : null}
            </div>;
          }
          const chat = entry.chat;
          const projectId = entry.kind === "chat" && entry.nested ? entry.projectId : undefined;
          const contextLabel = entry.kind === "chat" && !entry.nested ? entry.projectName ?? entry.parentTitle : undefined;
          const children = entry.kind === "chat" && !entry.nested ? subthreads.get(chat.id) ?? [] : [];
          const childrenCollapsed = children.length > 0 && collapsedParents.has(chat.id);
          const hiddenStatus = childrenCollapsed
            ? hiddenSubthreadStatus(children, workingSessions, waitingSessions, activeChatId) : undefined;
          const childLabel = `${String(children.length)} sub-thread${children.length === 1 ? "" : "s"}`;
          // Project-owned snooze applies to children, but a longer independent child snooze wins.
          const projectSnoozedTill = projectId === undefined
            ? 0 : projects.find((project) => project.id === projectId)?.snoozedTill ?? 0;
          const inherited = entry.kind === "chat" && !entry.nested ? entry.inheritedSnoozedTill : undefined;
          const snoozedTill = Math.max(chat.snoozedTill ?? 0, projectSnoozedTill, inherited ?? 0);
          const waitingForUser = waitingSessions.has(chat.id);
          const attentionLabel = waitingForUser ? "Waiting for you" : "Needs attention";
          const status = chatPresentationStatus({
            background: isBackground(chat),
            working: workingSessions.has(chat.id),
            waitingForUser,
            needsAttention: chat.needsAttention,
          });
          return (
            <ChatPeek key={`${entry.kind === "subthread" ? `subthread:${entry.parentChatId}` : entry.pinned ? "pinned" : entry.nested ? "project" : "chat"}:${chat.id}`}
              chat={chat} delay={650}>
            <div className={entry.kind === "subthread" ? "chat-list-item project-chat-item subthread-chat-item"
                : projectId !== undefined ? "chat-list-item project-chat-item" : "chat-list-item"}
              data-project-color={projectId !== undefined ? projectColorIndex(projectId) : undefined}
              data-nesting={entry.kind === "subthread" ? "subthread" : children.length > 0 ? "parent" : undefined}>
              <ContextMenu>
                <ContextMenuTrigger
                  render={
                    <Button unstyled
                      type="button"
                      className={chat.id === activeChatId ? "chat-row active" : "chat-row"}
                      data-semantic-id="chat-navigation-row"
                      data-testid="chat-navigation-row"
                      data-kind={chat.kind}
                      data-selected={chat.id === activeChatId}
                      data-snoozed={snoozedTill > snoozeNow}
                      data-status={waitingForUser ? "waiting" : status === "working" ? "running" : status ?? "idle"}
                      onClick={() => selectChat(chat.id)}
                      aria-current={chat.id === activeChatId ? "page" : undefined}
                    />
                  }
                >
                  <span className="chat-title-row">
                    {status === "working" ? (
                      <span className="chat-status working" role="img" aria-label="Working" title="Working">
                        <AgentMark state="working" size={14} />
                      </span>
                    ) : status === "attention" ? (
                      <span
                        className="chat-status attention"
                        role="img"
                        aria-label={attentionLabel}
                        title={attentionLabel}
                      >
                        <CircleAlert aria-hidden="true" />
                      </span>
                    ) : null}
                    <span className="chat-title"><ChatEmoji chat={chat} />{chat.title}
                      {contextLabel ? <span className="chat-project-context">{contextLabel}</span> : null}
                    </span>
                    {snoozedTill > snoozeNow ? <>
                      <span className="chat-snoozed" role="img" aria-label={snoozedUntilLabel(snoozedTill)}
                        title={snoozedUntilLabel(snoozedTill)}><Clock3 aria-hidden="true" /></span>
                      <SnoozeTime snoozedTill={snoozedTill} />
                    </> : <span className="chat-meta">{chatMeta(view === "default" ? chat.lastMessageAt : lastActivity(chat))}</span>}
                  </span>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-52">
                  <ContextMenuItem
                    onClick={() => openDialog({ kind: "rename", chat })}
                  >
                    <Pencil />
                    Rename
                  </ContextMenuItem>
                  {!chat.surface ? <ContextMenuItem
                    disabled={
                      chat.needsAttention || chat.lastCompletedAt === undefined
                    }
                    onClick={() => onMarkUnread(chat.id)}
                  >
                    <Mail />
                    Mark as unread
                  </ContextMenuItem> : null}
                  <ContextMenuItem onClick={() => onSetPinned(chat.id, !chat.pinned)}>
                    <Pin />
                    {chat.pinned ? "Unpin" : "Pin"}
                  </ContextMenuItem>
                  <ChatVisibilityAction chatId={chat.id} surface="context" />
                  <SnoozeMenu target={{ ...chat, kind: "chat" }} />
                  <ContextMenuItem onClick={() => onArchive(chat.id)}>
                    <Archive />
                    Archive
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    variant="destructive"
                    onClick={() => openDialog({ kind: "delete", chat })}
                  >
                    <Trash2 />
                    Delete
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="mobile-chat-actions-trigger"
                aria-label={`Actions for ${chat.title}`}
                aria-haspopup="dialog"
                aria-expanded={mobileActionsChat?.id === chat.id}
                title={`Actions for ${chat.title}`}
                onClick={() => setMobileActionsChat(chat)}
              >
                <Ellipsis aria-hidden="true" />
              </Button>
              {children.length > 0 ? <Button type="button" variant="ghost" size="xs" className="subthread-collapse-toggle"
                aria-expanded={!childrenCollapsed} data-status={hiddenStatus}
                aria-label={`${childrenCollapsed ? "Show" : "Hide"} ${childLabel} of ${chat.title}${hiddenStatus === "attention"
                  ? ", one needs attention" : hiddenStatus === "working" ? ", one is working" : ""}`}
                title={childrenCollapsed ? `Show ${childLabel}` : `Hide ${childLabel}`}
                onClick={() => toggleParentCollapsed(chat.id)}>
                <span className="subthread-count">{children.length}</span><ChevronDown aria-hidden="true" />
              </Button> : null}
            </div>
            </ChatPeek>
          );
        })}
      </div>

      {mobileActionsChat ? (() => {
        const chat = mobileActionsChat;
        const close = () => setMobileActionsChat(undefined);
        const run = (action: () => void) => () => { close(); action(); };
        return <ChatActionSheet semanticId="chat-actions-dialog" title={chat.title} meta={`Active ${chatMeta(view === "default" ? chat.lastMessageAt : lastActivity(chat))}`}
          onClose={close} snooze={{ ...chat, kind: "chat" }}
          tiles={<>
            <ChatActionTile icon={Pencil} label="Rename" onClick={run(() => openDialog({ kind: "rename", chat }))} />
            <ChatActionTile icon={Pin} label={chat.pinned ? "Unpin" : "Pin"} active={chat.pinned}
              onClick={run(() => onSetPinned(chat.id, !chat.pinned))} />
            {!chat.surface ? <ChatActionTile icon={Mail} label="Mark unread" disabled={chat.needsAttention || chat.lastCompletedAt === undefined}
              onClick={run(() => onMarkUnread(chat.id))} /> : null}
          </>}
          rows={<>
            <ChatVisibilityAction chatId={chat.id} surface="sheet" onClose={close} />
            <ChatActionRow icon={Archive} label="Archive" onClick={run(() => onArchive(chat.id))} />
          </>}
          danger={<ChatActionRow icon={Trash2} label="Delete chat" destructive onClick={run(() => openDialog({ kind: "delete", chat }))} />} />;
      })() : null}

      {mobileActionsProject ? (() => {
        const project = mobileActionsProject;
        const close = () => setMobileActionsProject(undefined);
        const run = (action: () => void) => () => { close(); action(); };
        return <ChatActionSheet semanticId="project-actions-dialog" title={project.name} onClose={close}
          snooze={{ ...project, kind: "project" }}
          tiles={<>
            <ChatActionTile icon={MessageSquarePlus} label="New thread" disabled={!connection || Boolean(creatingThreadProjectId)}
              onClick={run(() => void startProjectThread(project.id))} />
            <ChatActionTile icon={ArrowUp} label="Move up" disabled={!connection || project.id === firstActiveProjectId}
              onClick={run(() => void moveProjectUp(project.id))} />
          </>}
          rows={<ChatActionRow icon={Archive} label="Archive project" disabled={!connection} onClick={run(() => void archiveProject(project.id))} />} />;
      })() : null}

      <footer className="sidebar-views" data-semantic-id="chat-sidebar-footer">
        <SidebarViewPicker value={view} onChange={(next) => {
          saveSidebarView(next);
          setView(next);
        }} />
      </footer>

      <Dialog open={projectDialogOpen} onOpenChange={(open) => { if (!creatingProject) setProjectDialogOpen(open); }}>
        <DialogContent className="project-create-dialog">
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>Create a project chat to plan work and delegate named threads.</DialogDescription>
          <form onSubmit={(event) => void submitProject(event)}>
            <div className="project-fields"><label htmlFor="project-name">Project name</label><Input id="project-name" value={projectName} onChange={(event) => setProjectName(event.target.value)} maxLength={120} required autoFocus /></div>
            <div className="project-fields"><label htmlFor="project-create-instructions">Instructions</label><textarea id="project-create-instructions" value={projectInstructions} onChange={(event) => setProjectInstructions(event.target.value)} maxLength={60_000} rows={6} placeholder="What should this project know and prioritize?" /><p>Saved as instructions.md in the project folder.</p></div>
            {projectError ? <p role="alert">{projectError}</p> : null}
            <div className="project-actions"><Button type="button" variant="outline" onClick={() => setProjectDialogOpen(false)} disabled={creatingProject}>Cancel</Button><Button type="submit" disabled={creatingProject || !connection || !projectName.trim()}>{creatingProject ? "Creating…" : "Create project"}</Button></div>
          </form>
        </DialogContent>
      </Dialog>

      {dialog ? (
        <Dialog open onOpenChange={(open) => !open && setDialog(undefined)}>
          <DialogContent className="edit-chat-dialog" showCloseButton={false}>
            <form onSubmit={submitDialog}>
              <DialogTitle>
                {dialog.kind === "rename" ? "Rename chat" : "Delete chat?"}
              </DialogTitle>
            {dialog.kind === "rename" ? (
              <Input
                autoFocus
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                maxLength={120}
                aria-label="Chat name"
              />
            ) : (
              <DialogDescription>
                {dialog.chat.surface ? <>This removes the link to “{dialog.chat.title}”. It won’t stop the linked process.</>
                  : <>“{dialog.chat.title}” and its conversation history will be permanently deleted.</>}
              </DialogDescription>
            )}
            <div className="dialog-actions">
              <DialogClose render={<Button type="button" variant="outline" />}>
                Cancel
              </DialogClose>
              <Button type="submit" variant={dialog.kind === "delete" ? "destructive" : "default"}>
                {dialog.kind === "delete" ? <Trash2 /> : null}
                {dialog.kind === "rename" ? "Rename" : "Delete"}
              </Button>
            </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

    </nav>
    </SnoozeActionsProvider>
  );
});
