import { createContext, use, useCallback, useRef, useState, type ReactNode } from "react";
import { Layers, LayoutGrid, PanelLeft, PanelRight, X } from "lucide-react";

import { Button } from "./ui/button.js";

export type WorkspaceSurface = "chats" | "conversation" | "canvas";
interface WorkspaceNavigationState {
  surface: WorkspaceSurface;
  selectSurface(surface: WorkspaceSurface): void;
  toggleChats(): void;
  chatsCollapsed: boolean;
  canvasAvailable: boolean;
  /** Phones: the nav island shown above the composer's left round button. */
  navOpen: boolean;
  setNavOpen(open: boolean): void;
  /** Phones: the canvas island shown above the composer's right round button. */
  canvasOpen: boolean;
  setCanvasOpen(open: boolean): void;
  /** The nav island asks before it is put away, e.g. over an unsaved settings page. */
  setNavLeaveGuard(guard: ((leave: () => void) => void) | undefined): void;
}
const WorkspaceNavigationContext = createContext<WorkspaceNavigationState | undefined>(undefined);

export function WorkspaceNavigationProvider({ children, toggleChats, chatsCollapsed, canvasAvailable, onOpenConversation }: {
  children: ReactNode;
  toggleChats(): void;
  chatsCollapsed: boolean;
  canvasAvailable: boolean;
  onOpenConversation(): void;
}) {
  const [surface, setSurface] = useState<WorkspaceSurface>("conversation");
  // At most one phone island is up: opening one puts the other away.
  const [phoneIsland, setPhoneIsland] = useState<"nav" | "canvas">();
  const current = useRef(phoneIsland);
  current.current = phoneIsland;
  const leaveGuard = useRef<((leave: () => void) => void) | undefined>(undefined);
  const setNavLeaveGuard = useCallback((guard: ((leave: () => void) => void) | undefined) => { leaveGuard.current = guard; }, []);
  // Anything that puts the nav island away goes through its guard first.
  const leaveNav = useCallback((leave: () => void) => {
    const guard = leaveGuard.current;
    if (guard && current.current === "nav") guard(leave); else leave();
  }, []);
  const setNavOpen = useCallback((open: boolean) => {
    if (open) setPhoneIsland("nav");
    else leaveNav(() => setPhoneIsland((island) => island === "nav" ? undefined : island));
  }, [leaveNav]);
  const setCanvasOpen = useCallback((open: boolean) => {
    if (open) leaveNav(() => setPhoneIsland("canvas"));
    else setPhoneIsland((island) => island === "canvas" ? undefined : island);
  }, [leaveNav]);
  const navOpen = phoneIsland === "nav";
  const canvasOpen = phoneIsland === "canvas" && canvasAvailable;
  const selectSurface = useCallback((next: WorkspaceSurface) => {
    if (next === "canvas" && !canvasAvailable) return;
    if (next !== "chats") onOpenConversation();
    setSurface(next);
  }, [canvasAvailable, onOpenConversation]);
  return <WorkspaceNavigationContext value={{ surface: surface === "chats" ? "chats" : surface === "canvas" && canvasAvailable ? "canvas" : "conversation", selectSurface, toggleChats, chatsCollapsed, canvasAvailable, navOpen, setNavOpen, canvasOpen, setCanvasOpen, setNavLeaveGuard }}>
    {children}
  </WorkspaceNavigationContext>;
}

export function useOptionalWorkspaceNavigation(): WorkspaceNavigationState | undefined {
  return use(WorkspaceNavigationContext);
}

export function useWorkspaceNavigation(): WorkspaceNavigationState {
  const navigation = use(WorkspaceNavigationContext);
  if (!navigation) throw new Error("Workspace navigation requires its provider");
  return navigation;
}

/** Mobile top bar: the chat list sits behind the left edge, like the desktop sidebar. */
export function MobileChatsButton() {
  const { surface, selectSurface } = useWorkspaceNavigation();
  const open = surface === "chats";
  return <Button unstyled type="button" className="topbar-icon-button" data-semantic-id="mobile-chats-toggle"
    aria-pressed={open} aria-label={open ? "Back to conversation" : "Chats"}
    onClick={() => selectSurface(open ? "conversation" : "chats")}>
    <PanelLeft aria-hidden="true" />
  </Button>;
}

/** Phones: the round button left of the composer pops the nav island up above itself. */
export function ComposerNavButton() {
  const { navOpen, setNavOpen } = useWorkspaceNavigation();
  return <Button unstyled type="button" className="composer-nav-button" data-semantic-id="composer-nav-button"
    data-testid="composer-nav-button" data-nav-toggle aria-expanded={navOpen} aria-controls="mobile-nav-island"
    aria-label={navOpen ? "Close menu" : "Menu"} title="Menu" onClick={() => setNavOpen(!navOpen)}>
    {navOpen ? <X aria-hidden="true" /> : <LayoutGrid aria-hidden="true" />}
  </Button>;
}

/** Phones: the round button right of the composer pops the canvas island up above itself. */
export function ComposerCanvasButton() {
  const { canvasOpen, setCanvasOpen, canvasAvailable } = useWorkspaceNavigation();
  if (!canvasAvailable) return null;
  return <Button unstyled type="button" className="composer-nav-button" data-semantic-id="composer-canvas-button"
    data-testid="composer-canvas-button" data-nav-toggle aria-expanded={canvasOpen} aria-controls="mobile-canvas-island"
    aria-label={canvasOpen ? "Close canvas" : "Canvas"} title="Canvas" onClick={() => setCanvasOpen(!canvasOpen)}>
    {canvasOpen ? <X aria-hidden="true" /> : <Layers aria-hidden="true" />}
  </Button>;
}

/** Mobile top bar: the canvas sits behind the right edge. */
export function MobileCanvasButton() {
  const { surface, selectSurface, canvasAvailable } = useWorkspaceNavigation();
  if (!canvasAvailable) return null;
  const open = surface === "canvas";
  return <Button unstyled type="button" className="topbar-icon-button" data-semantic-id="mobile-canvas-toggle"
    aria-pressed={open} aria-label={open ? "Back to conversation" : "Canvas"}
    onClick={() => selectSurface(open ? "conversation" : "canvas")}>
    <PanelRight aria-hidden="true" />
  </Button>;
}
