import { openConnections } from "./composer/suggestion-queries.js";
import { AppRoute } from "../../../scripts/app-routes.mjs";
import type { CoreStateEnvelope } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { AlarmClock, ChevronRight, MessagesSquare, PanelLeftClose, PanelLeftOpen, Plus, Search, SlidersHorizontal, VenetianMask } from "lucide-react";
import { SETTINGS_GROUP_ICONS } from "../settings-icons.js";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { activityStateOptions, automationStateOptions, bootstrapStateOptions, chatStateOptions, useCoreConnection } from "../app-state-query.js";
import { setBrowserTabAttentionCount } from "../pwa-identity.js";
import { unreadBadgeText } from "../chat-unread.js";
import { chatRailAttention } from "../chat-rail-attention.js";
import { scheduleSnoozeExpiry } from "../chat-snooze.js";
import { SETTINGS_PAGES, type SettingsGroupId, type SettingsView } from "../settings-layout.js";
import { useAvailableSettingsGroups } from "./AppSettings.js";
import { SettingsDraftProvider, useSettingsDirty, useSettingsLeaveGuard } from "./SettingsDraftGuard.js";
import { assetUrl } from "../asset-url.js";
import { Link } from "@tanstack/react-router";

import { useSettingsNavigation } from "./SettingsNavigation.js";
import { PeekHeaderActions, PeekIsland, PeekIslandButton, type PeekIslandState, usePeekIsland, usePhoneIslandReveal } from "./PeekIsland.js";
import { useAskPromiBesidePage } from "./AskPromiPanel.js";
import { pagePanelTurn, type PagePanels } from "../page-panel-turns.js";
import { Button } from "./ui/button.js";
import { useWorkspaceNavigation } from "./WorkspaceNavigation.js";
import { useMobileLayout } from "../use-mobile-layout.js";

/** Global navigation stays available when the chat sidebar is closed or not on screen. */
export function UtilityBar({ children, footer, recent }: { children: ReactNode; footer: ReactNode; recent?: ReactNode }) {
  const { toggleChats, chatsCollapsed } = useWorkspaceNavigation();
  const chatsLabel = chatsCollapsed ? "Open chats" : "Collapse chats";
  return (
    <nav className="utility-bar" aria-label="Promi" data-semantic-id="utility-bar" data-testid="utility-bar">
      <div className="utility-bar-actions" data-testid="utility-actions" data-semantic-id="utility-actions">
        <Button unstyled type="button" className="utility-button utility-sidebar-toggle" onClick={toggleChats}
          aria-label={chatsLabel} title={chatsLabel} aria-expanded={!chatsCollapsed} data-testid="toggle-chats"
          data-semantic-id="chat-sidebar-toggle">
          {chatsCollapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
        </Button>
        {children}
      </div>
      {chatsCollapsed ? <div className="utility-recent-chats" data-testid="recent-chats-region">{recent}</div> : null}
      <div className="utility-bar-footer" data-testid="utility-footer">{footer}</div>
    </nav>
  );
}

export function HomeButton({ disabled, onNavigate }: {
  disabled: boolean;
  onNavigate: () => void;
}) {
  return (
    <Link
      to={AppRoute.Chat}
      search={{}}
      className="utility-button utility-home"
      onClick={onNavigate}
      disabled={disabled}
      title="Promi home"
      aria-label="Promi home"
      data-testid="home-navigation"
      data-semantic-id="home-navigation"
    >
      <img src={assetUrl("logo.png")} alt="" />
    </Link>
  );
}

export function NewChatButtons({
  disabled,
  onCreate,
  onCreateTemporary,
}: {
  disabled: boolean;
  onCreate: () => void;
  onCreateTemporary: () => void;
}) {
  return (
    <>
      <NewChatButton disabled={disabled} onCreate={onCreate} />
      <Button unstyled
        type="button"
        className="utility-button"
        disabled={disabled}
        onClick={onCreateTemporary}
        title="Temporary chat — only accessible from its link"
        aria-label="New temporary chat"
        data-semantic-id="temporary-chat-navigation"
      >
        <VenetianMask aria-hidden="true" />
      </Button>
    </>
  );
}

/** The rail and Chats heading use the same action and disabled state. */
export function NewChatButton({ disabled, onCreate, className = "utility-button" }: {
  disabled: boolean;
  onCreate(): void;
  className?: string;
}) {
  return <Button type="button" variant="ghost" size="icon-sm" className={className}
    disabled={disabled} onClick={onCreate} title="New chat" aria-label="New chat"
    data-semantic-id="new-chat-navigation"><Plus aria-hidden="true" /></Button>;
}

export function AutomationsButton({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  return (
    <Button unstyled
      type="button"
      className="utility-button"
      onClick={onOpen}
      title="Automations"
      aria-label="Automations"
      aria-current={active ? "page" : undefined}
      data-semantic-id="automations-navigation"
    >
      <AlarmClock aria-hidden="true" />
    </Button>
  );
}

export function SettingsButton() {
  const { settingsOpen, openSettings } = useSettingsNavigation();
  return (
    <Button unstyled
      type="button"
      className="utility-button"
      onClick={() => openSettings()}
      title="Settings"
      aria-label="Settings"
      aria-current={settingsOpen ? "page" : undefined}
      data-semantic-id="settings-navigation"
    >
      <SlidersHorizontal aria-hidden="true" />
    </Button>
  );
}

type NavPeek = "chats" | "search" | "automations" | "settings";
const NAV_PEEKS: readonly string[] = ["chats", "search", "automations", "settings"];
const isNavPeek = (value: string): value is NavPeek => NAV_PEEKS.includes(value);
const NAV_PEEK_LABELS: Record<NavPeek, string> = { chats: "Chats", search: "Search chats", automations: "Automations", settings: "Settings" };
const selectAutomations = (envelope: Extract<CoreStateEnvelope, { section: "automations" }>) => envelope.state.automations;

const selectRailChats = ({ state }: Extract<CoreStateEnvelope, { section: "chats" }>) => ({ chats: state.chats, workingIds: state.workingSessionIds });
const selectProjectMembership = ({ state }: Extract<CoreStateEnvelope, { section: "bootstrap" }>) => ({ projects: state.projects, threads: state.projectThreads });

const selectWaitingChatIds = ({ state }: Extract<CoreStateEnvelope, { section: "activity" }>) =>
  [...new Set(state.interactions.map((interaction) => interaction.sessionId))];

function useChatsAttention() {
  const connection = useCoreConnection();
  const { data: chats } = useQuery({ ...chatStateOptions(connection), select: selectRailChats });
  const { data: waitingIds } = useQuery({ ...activityStateOptions(connection), select: selectWaitingChatIds });
  const { data: membership } = useQuery({ ...bootstrapStateOptions(connection), select: selectProjectMembership });
  const [snoozeClock, setSnoozeClock] = useState(Date.now);
  useEffect(() => scheduleSnoozeExpiry([...(chats?.chats ?? []), ...(membership?.projects ?? [])], () => setSnoozeClock(Date.now())), [chats?.chats, membership?.projects, snoozeClock]);
  const { needsAction, unread, running, total } = useMemo(() => chatRailAttention(
    chats?.chats ?? [], membership?.projects ?? [], membership?.threads ?? [], chats?.workingIds ?? [], waitingIds ?? [], Date.now(),
  ), [chats, membership, waitingIds, snoozeClock]);
  return {
    needsAction,
    total,
    running,
    label: ["Chats", needsAction > 0 ? `${needsAction} ${needsAction === 1 ? "needs" : "need"} action` : "",
      unread > 0 ? `${unread} unread` : "", running > 0 ? `${running} running` : ""].filter(Boolean).join(" · "),
  };
}

export function ChatsNavIcon({ running, total, needsAction }: { running: boolean; total: number; needsAction: boolean }) {
  const sweep = useId();
  return <span className="nav-chats-icon" aria-hidden="true">
    <MessagesSquare stroke={running ? `url(#${sweep}) currentColor` : "currentColor"}>
      {running ? <defs>
        <linearGradient id={sweep} x1="-0.75" x2="1.75" y1="0" y2="0.4">
          <stop offset="40%" stopColor="currentColor" />
          <stop offset="50%" stopColor="color-mix(in srgb, var(--accent) 70%, currentColor)" />
          <stop offset="60%" stopColor="currentColor" />
          <animateTransform attributeName="gradientTransform" type="translate" from="1.6 0" to="-1.6 0"
            dur="2.4s" repeatCount="indefinite" />
        </linearGradient>
      </defs> : null}
    </MessagesSquare>
    {total > 0 ? <span className="nav-chats-badge" data-semantic-id="chats-attention-count"
      data-needs-action={needsAction}>{unreadBadgeText(total)}</span> : null}
  </span>;
}

/**
 * Chats and Search always open in the island. Settings and Automations have desktop
 * previews, but phones go straight to the page so an outside tap cannot dismiss it.
 */
type NavIslandProps = {
  newChat: ReactNode;
  /** Search across chats (⌘K). */
  search?: ReactNode;
  /** The chat list, shown in the Chats peek. */
  chats: ReactNode;
  automationsActive: boolean;
  onOpenAutomations(): void;
};

export function NavIsland(props: NavIslandProps) {
  return <SettingsDraftProvider><NavIslandContents {...props} /></SettingsDraftProvider>;
}

function NavIslandContents({ newChat, chats, search, automationsActive, onOpenAutomations }: NavIslandProps) {
  const island = usePeekIsland({ storageKey: "promi-nav-pinned", isPeek: isNavPeek });
  const { peek, pinned, dismiss } = island;
  const chatAttention = useChatsAttention();
  const { total: attentionCount } = chatAttention;
  useEffect(() => { setBrowserTabAttentionCount(attentionCount); }, [attentionCount]);
  useEffect(() => () => setBrowserTabAttentionCount(0), []);
  const { settingsOpen, openSettings } = useSettingsNavigation();
  const location = useRouterState({ select: (state) => state.location.href });
  const mobile = useMobileLayout();
  const { navOpen, setNavOpen, setNavLeaveGuard } = useWorkspaceNavigation();
  // Leaving an unsaved settings page, by any route, asks first. Only while there is something
  // unsaved: an installed guard also stops hover from switching or closing peeks.
  const requestLeave = useSettingsLeaveGuard();
  const settingsDirty = useSettingsDirty();
  const { setLeaveGuard } = island;
  useEffect(() => {
    const guard = settingsDirty ? requestLeave : undefined;
    setLeaveGuard(guard); setNavLeaveGuard(guard);
    return () => { setLeaveGuard(undefined); setNavLeaveGuard(undefined); };
  }, [settingsDirty, requestLeave, setLeaveGuard, setNavLeaveGuard]);
  // Opening anything (a chat, a page, Settings) folds a floating peek away, and the phone island with it.
  useEffect(() => { if (mobile) setNavOpen(false); else dismiss(); }, [location, mobile, dismiss, setNavOpen]);
  useEffect(() => { if (settingsOpen) { if (mobile) setNavOpen(false); else dismiss(); } }, [settingsOpen, mobile, dismiss, setNavOpen]);
  usePagePanelTurns(island, { page: settingsOpen || Boolean(automationsActive), settingsOpen, mobile });
  usePhoneIslandReveal(island, mobile, navOpen, setNavOpen);
  // Settings drills down: groups, then a group's pages. The breadcrumb on top steps back.
  const [settingsGroup, setSettingsGroup] = useState<SettingsGroupId>();
  useEffect(() => { if (peek !== "settings") setSettingsGroup(undefined); }, [peek]);
  const settingsGroups = useAvailableSettingsGroups();
  const openGroup = settingsGroups.find((group) => group.id === settingsGroup);
  const title = peek === "settings" && openGroup
    ? <nav className="peek-breadcrumb" aria-label="Settings path">
      <button type="button" className="peek-breadcrumb-link" onClick={() => setSettingsGroup(undefined)}>Settings</button>
      <ChevronRight aria-hidden="true" /><span aria-current="page">{openGroup.label}</span>
    </nav> : undefined;
  // ⌘/Ctrl+K opens the island's search (raising it first on a phone), or closes it again.
  const hasSearch = search !== undefined && search !== null;
  const { open: openPeek, close: closePeek } = island;
  useEffect(() => {
    if (!hasSearch) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLocaleLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      if (peek === "search") { closePeek(); if (mobile) setNavOpen(false); return; }
      if (mobile) setNavOpen(true);
      openPeek("search");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasSearch, peek, mobile, openPeek, closePeek, setNavOpen]);

  // Hover peeks; a click does the button's own thing. Chats and Search have no page of their own,
  // so a click pins their peek open (and a second click closes it).
  const pin = (id: NavPeek) => () => { if (pinned && peek === id) island.close(); else { island.open(id); island.setPinned(true); } };
  const activate: Partial<Record<NavPeek, () => void>> = {
    chats: pin("chats"),
    search: pin("search"),
    automations: () => { dismiss(); onOpenAutomations(); },
    settings: () => { dismiss(); openSettings(); },
  };
  const button = (id: NavPeek, icon: ReactNode, extra?: { current?: boolean; testId?: string }) =>
    <PeekIslandButton label={id === "chats" ? chatAttention.label : NAV_PEEK_LABELS[id]} active={peek === id} pinned={pinned} current={extra?.current} testId={extra?.testId}
      onClick={() => island.toggle(id)} {...(mobile ? {} : { onActivate: activate[id] })} onHover={() => island.hoverOpen(id)}>{icon}</PeekIslandButton>;
  return <PeekIsland state={island} side="left" label="Promi" semanticId="nav-island" testId="utility-bar"
    id="mobile-nav-island" revealed={mobile ? navOpen : undefined}
    panelLabel={peek ? NAV_PEEK_LABELS[peek] : ""} title={title}
    buttons={<>
      {/* Things that act straight away sit on top, set apart from the buttons that open a menu. */}
      <div className="nav-island-actions" data-semantic-id="nav-island-actions">{newChat}</div>
      <span className="peek-island-divider" aria-hidden="true" />
      {button("chats", <ChatsNavIcon running={chatAttention.running > 0} total={chatAttention.total}
        needsAction={chatAttention.needsAction > 0} />, { testId: "toggle-chats" })}
      {search ? button("search", <Search />, { testId: "search-navigation" }) : null}
      {mobile ? <AutomationsButton active={automationsActive} onOpen={onOpenAutomations} />
        : button("automations", <AlarmClock />, { current: automationsActive })}
      {mobile ? <SettingsButton /> : button("settings", <SlidersHorizontal />, { current: settingsOpen })}
    </>}>
    {peek === "chats" ? <div className="nav-peek-chats">{chats}</div>
      : peek === "search" ? <div className="nav-peek-search">{search}</div>
      : peek === "automations" ? <AutomationsPeek onOpen={() => { dismiss(); onOpenAutomations(); }} />
        : <>
          <PeekHeaderActions>
            <Button unstyled type="button" className="nav-peek-link" onClick={() => { dismiss(); openConnections(); }}>Connections</Button>
            <Button unstyled type="button" className="nav-peek-link" onClick={() => { dismiss(); openSettings(); }}>Open</Button>
          </PeekHeaderActions>
          <SettingsPeek groups={settingsGroups} group={openGroup} onGroup={setSettingsGroup}
            onOpen={(view) => { dismiss(); openSettings(view); }} />
        </>}
  </PeekIsland>;
}

/** Desktop pages without a chat show one side panel at a time; see {@link pagePanelTurn}. */
function usePagePanelTurns(island: PeekIslandState<NavPeek>, { page, settingsOpen, mobile }: { page: boolean; settingsOpen: boolean; mobile: boolean }) {
  const promi = useAskPromiBesidePage();
  const promiOpen = promi?.open ?? false;
  const closePromi = promi?.close;
  const { peek, pinned, open, close, setPinned } = island;
  const now: PagePanels = { page, settingsOpen, promiOpen, docked: pinned && peek !== undefined };
  const before = useRef(now);
  const suspended = useRef<NavPeek>(undefined);
  // No dependency list: each commit is compared with the previous one.
  useEffect(() => {
    const previous = before.current;
    before.current = now;
    if (mobile) return;
    const turn = pagePanelTurn(previous, now, suspended.current !== undefined);
    if (turn === "suspend-peek") { suspended.current = peek; close(); }
    else if (turn === "close-promi") { suspended.current = undefined; closePromi?.(); }
    else if (turn === "restore-peek" && suspended.current) { open(suspended.current); setPinned(true); }
    if (!page) suspended.current = undefined;
  });
}

function AutomationsPeek({ onOpen }: { onOpen(): void }) {
  const connection = useCoreConnection();
  const { data: automations } = useQuery({ ...automationStateOptions(connection), select: selectAutomations });
  return <>
    <PeekHeaderActions><Button unstyled type="button" className="nav-peek-link" onClick={onOpen}>Open</Button></PeekHeaderActions>
    <div className="nav-peek-list">
      {automations === undefined ? <p className="nav-peek-empty">Loading…</p>
        : automations.length === 0 ? <div className="nav-peek-blank">
          <span className="nav-peek-blank-icon"><AlarmClock aria-hidden="true" /></span>
          <strong>Nothing scheduled yet</strong>
          <span>Have Promi do something on a schedule, or whenever you ask.</span>
          <Button type="button" variant="secondary" size="sm" onClick={onOpen}>Set one up</Button>
        </div>
          : automations.map((automation) => <button key={automation.id} type="button" className="nav-peek-row" onClick={onOpen}>
            <span className="island-row-dot" data-state={automation.enabled ? "unread" : "today"} aria-hidden="true" />
            <span className="island-row-title">{automation.name}</span>
            <ChevronRight className="island-row-chevron" aria-hidden="true" />
          </button>)}
    </div>
  </>;
}

function SettingsPeek({ groups, group, onGroup, onOpen }: {
  groups: ReturnType<typeof useAvailableSettingsGroups>;
  group: ReturnType<typeof useAvailableSettingsGroups>[number] | undefined;
  onGroup(id: SettingsGroupId): void;
  onOpen(view: SettingsView): void;
}) {
  if (group) {
    return <div className="nav-peek-list" data-semantic-id="settings-group-pages">
      {group.pages.map((view) => {
        const page = SETTINGS_PAGES[view];
        return <button key={view} type="button" className="nav-peek-row nav-peek-page" onClick={() => onOpen(view)}>
          <span className="nav-peek-page-text"><span className="island-row-title">{page.label}</span><small>{page.description}</small></span>
          <ChevronRight className="island-row-chevron" aria-hidden="true" />
        </button>;
      })}
    </div>;
  }
  return <div className="nav-peek-list" data-semantic-id="settings-groups">
    {groups.map((entry) => {
      const Icon = SETTINGS_GROUP_ICONS[entry.id as SettingsGroupId];
      return <button key={entry.id} type="button" className="nav-peek-row" data-icon onClick={() => onGroup(entry.id as SettingsGroupId)}>
        <Icon className="nav-peek-row-icon" aria-hidden="true" />
        <span className="island-row-title">{entry.label}</span>
        <ChevronRight className="island-row-chevron" aria-hidden="true" />
      </button>;
    })}
  </div>;
}