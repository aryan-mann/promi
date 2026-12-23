import {
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import {
  Activity,
  createContext,
  use,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { Panel, Separator, usePanelRef } from "react-resizable-panels";

import { isMobileLayoutViewport, useMobileLayout } from "../use-mobile-layout.js";
import { useWorkspaceNavigation } from "./WorkspaceNavigation.js";
import { Button } from "./ui/button.js";

export interface SidebarHandle {
  collapse(): void;
  expand(): void;
  closeOnNavigation(): void;
}

export interface SidebarState {
  readonly collapsed: boolean;
  setCollapsed(collapsed: boolean): void;
}

/** A shared owner lets a panel and an external rail control reflect the same resize/collapse state. */
export function useSidebarState(storageKey: string): SidebarState {
  const [collapsed, setCollapsed] = useState(() => readInitialCollapsed(storageKey));
  return { collapsed, setCollapsed };
}

export function toggleSidebar(sidebar: SidebarHandle | null, collapsed: boolean): void {
  if (collapsed) sidebar?.expand();
  else sidebar?.collapse();
}

interface SidebarGroupMember {
  isOpen(): boolean;
  collapse(): void;
}

/**
 * Desktop sidebars in one layout take turns: opening one collapses any other that is open. If both
 * start open (from saved widths), the one that mounts later collapses, so the Chats list stays.
 */
export interface SidebarGroup {
  join(id: string, member: SidebarGroupMember): () => void;
  opened(id: string): void;
}

export function createSidebarGroup(): SidebarGroup {
  const members = new Map<string, SidebarGroupMember>();
  return {
    join(id, member) {
      if (member.isOpen() && [...members.values()].some((other) => other.isOpen())) member.collapse();
      members.set(id, member);
      return () => {
        if (members.get(id) === member) members.delete(id);
      };
    },
    opened(id) {
      for (const [otherId, other] of members) {
        if (otherId !== id && other.isOpen()) other.collapse();
      }
    },
  };
}

export const SidebarGroupContext = createContext<SidebarGroup | null>(null);

interface SidebarSizes {
  readonly default: number;
  readonly max: number;
  readonly collapsed?: number;
  readonly collapseThreshold?: number;
}

interface SidebarProps {
  readonly ref?: Ref<SidebarHandle>;
  readonly id: string;
  readonly side: "left" | "right";
  readonly storageKey: string;
  readonly sizes: SidebarSizes;
  readonly label: string;
  readonly className?: string;
  readonly toggle?: boolean;
  readonly renderWhenCollapsed?: boolean;
  readonly collapsedContent?: ReactNode;
  readonly state?: SidebarState;
  readonly children: ReactNode;
}

const DEFAULT_COLLAPSED_SIZE = 42;
const DEFAULT_COLLAPSE_THRESHOLD = 100;
const SidebarVisibilityContext = createContext(true);

/** Visibility does not imply disposal for a canvas containing live embedded pages. */
export function useSidebarVisible(): boolean { return use(SidebarVisibilityContext); }

/** For panels that keep their contents mounted while hidden outside a Sidebar (a PeekIsland). */
export function SidebarVisibilityProvider({ visible, children }: { visible: boolean; children: ReactNode }) {
  return <SidebarVisibilityContext value={visible}>{children}</SidebarVisibilityContext>;
}

const SidebarNavigationContext = createContext<() => void>(() => {});

export function useCloseMobileSidebar(): () => void {
  return use(SidebarNavigationContext);
}

/**
 * A persistent, resizable panel with a mirrored floating collapse control.
 */
export function Sidebar({
  ref,
  id,
  side,
  storageKey,
  sizes,
  label,
  className,
  toggle = true,
  renderWhenCollapsed = false,
  collapsedContent,
  state,
  children,
}: SidebarProps) {
  const panelRef = usePanelRef();
  const mobile = useMobileLayout();
  const { surface, selectSurface } = useWorkspaceNavigation();
  const collapsedSize = sizes.collapsed ?? DEFAULT_COLLAPSED_SIZE;
  const collapseThreshold = sizes.collapseThreshold ?? DEFAULT_COLLAPSE_THRESHOLD;
  const ownState = useSidebarState(storageKey);
  const { collapsed, setCollapsed: setCollapsedState } = state ?? ownState;
  const [initialWidth] = useState(() => readInitialWidth(storageKey, sizes));
  const lastWidthRef = useRef(initialWidth);
  const group = use(SidebarGroupContext);
  // Read synchronously by the group, before React re-renders with the new state.
  const collapsedRef = useRef(collapsed);
  const setCollapsed = useCallback((value: boolean) => {
    const opening = collapsedRef.current && !value;
    collapsedRef.current = value;
    setCollapsedState(value);
    if (opening) group?.opened(id);
  }, [group, id, setCollapsedState]);

  const collapse = useCallback(() => {
    if (isMobileLayoutViewport()) {
      selectSurface("conversation");
      return;
    }
    setCollapsed(true);
    localStorage.setItem(collapsedStorageKey(storageKey), "true");
    panelRef.current?.resize(collapsedSize);
  }, [collapsedSize, panelRef, selectSurface, setCollapsed, storageKey]);

  const closeOnNavigation = useCallback(() => {
    if (isMobileLayoutViewport()) collapse();
  }, [collapse]);

  const restoreLastWidth = useCallback(() => {
    // Mobile mounts a separate surface, not a resizable panel.
    if (isMobileLayoutViewport()) return;
    panelRef.current?.resize(lastWidthRef.current);
  }, [panelRef]);

  const expand = useCallback(() => {
    if (isMobileLayoutViewport()) {
      selectSurface(side === "left" ? "chats" : "canvas");
      return;
    }
    setCollapsed(false);
    localStorage.setItem(collapsedStorageKey(storageKey), "false");
    restoreLastWidth();
  }, [restoreLastWidth, selectSurface, setCollapsed, side, storageKey]);

  useImperativeHandle(ref, () => ({ collapse, expand, closeOnNavigation }), [collapse, expand, closeOnNavigation]);

  // Mobile already shows one surface at a time.
  const collapseRef = useRef(collapse);
  useEffect(() => {
    collapseRef.current = collapse;
  }, [collapse]);
  useEffect(() => {
    if (!group || mobile) return;
    return group.join(id, { isOpen: () => !collapsedRef.current, collapse: () => collapseRef.current() });
  }, [group, id, mobile]);

  const saveCurrentWidth = useCallback(() => {
    const width = panelRef.current?.getSize().inPixels;
    if (width === undefined) return;
    if (sidebarWidthShouldCollapse(width, collapseThreshold)) {
      collapse();
      return;
    }
    const boundedWidth = Math.min(sizes.max, Math.round(width));
    lastWidthRef.current = boundedWidth;
    setCollapsed(false);
    localStorage.setItem(collapsedStorageKey(storageKey), "false");
    localStorage.setItem(widthStorageKey(storageKey), String(boundedWidth));
  }, [collapse, collapseThreshold, panelRef, setCollapsed, sizes.max, storageKey]);

  const saveWidthAfterPointerResize = useCallback(() => {
    requestAnimationFrame(saveCurrentWidth);
  }, [saveCurrentWidth]);

  const saveWidthAfterKeyboardResize = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (!isResizeKey(event.key)) return;
      requestAnimationFrame(saveCurrentWidth);
    },
    [saveCurrentWidth],
  );

  if (mobile) {
    const visible = surface === (side === "left" ? "chats" : "canvas");
    return <aside className="mobile-sidebar-panel" data-testid="sidebar-panel" data-semantic-id="sidebar-panel"
      data-side={side} data-collapsed={!visible} aria-label={label} hidden={!visible}>
      <SidebarNavigationContext value={closeOnNavigation}>
        <SidebarVisibilityContext value={visible}>
          {renderWhenCollapsed ? children : <Activity mode={visible ? "visible" : "hidden"}>{children}</Activity>}
        </SidebarVisibilityContext>
      </SidebarNavigationContext>
    </aside>;
  }

  const panel = (
    <Panel
      id={id}
      panelRef={panelRef}
      className={["resizable-sidebar-panel", className].filter(Boolean).join(" ")}
      defaultSize={collapsed ? collapsedSize : lastWidthRef.current}
      minSize={collapsedSize}
      maxSize={sizes.max}
      groupResizeBehavior="preserve-pixel-size"
    >
      <div
        className="resizable-sidebar-content"
        data-testid="sidebar-panel"
        data-semantic-id="sidebar-panel"
        data-side={side}
        data-collapsed={collapsed}
      >
        <SidebarNavigationContext value={closeOnNavigation}>
          <SidebarVisibilityContext value={!collapsed}>
            {renderWhenCollapsed ? <>
              <div style={{ display: collapsed ? "none" : "contents" }}>{children}</div>
              {collapsed ? collapsedContent : null}
            </> : collapsed ? collapsedContent : children}
          </SidebarVisibilityContext>
        </SidebarNavigationContext>
        {toggle && !(collapsed && collapsedSize === 0) ? (
          <Button unstyled
            type="button"
            className="resizable-sidebar-toggle"
            data-testid="sidebar-toggle"
            data-side={side}
            data-collapsed={collapsed}
            aria-expanded={!collapsed}
            title={`${collapsed ? "Open" : "Collapse"} ${label}`}
            aria-label={`${collapsed ? "Open" : "Collapse"} ${label}`}
            onClick={collapsed ? expand : collapse}
          >
            <SidebarToggleIcon side={side} collapsed={collapsed} />
          </Button>
        ) : null}
      </div>
    </Panel>
  );

  const separator = (
    <Separator
      id={`${id}-resize-handle`}
      className="resizable-sidebar-handle"
      aria-label={`Resize ${label}`}
      onPointerUp={saveWidthAfterPointerResize}
      onKeyUp={saveWidthAfterKeyboardResize}
    />
  );

  return side === "left" ? (
    <>
      {panel}
      {separator}
    </>
  ) : (
    <>
      {separator}
      {panel}
    </>
  );
}

function SidebarToggleIcon({
  side,
  collapsed,
}: {
  side: SidebarProps["side"];
  collapsed: boolean;
}) {
  if (side === "left") {
    return collapsed ? (
      <PanelLeftOpen aria-hidden="true" />
    ) : (
      <PanelLeftClose aria-hidden="true" />
    );
  }
  return collapsed ? (
    <PanelRightOpen aria-hidden="true" />
  ) : (
    <PanelRightClose aria-hidden="true" />
  );
}

export function sidebarWidthShouldCollapse(width: number, collapseThreshold: number): boolean {
  return width < collapseThreshold;
}

function readInitialCollapsed(storageKey: string): boolean {
  return localStorage.getItem(collapsedStorageKey(storageKey)) === "true";
}

function isResizeKey(key: string): boolean {
  return ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Enter"].includes(key);
}

function readInitialWidth(storageKey: string, sizes: SidebarSizes): number {
  const value = localStorage.getItem(widthStorageKey(storageKey));
  if (!value) return sizes.default;
  const stored = Number(value);
  const collapseThreshold = sizes.collapseThreshold ?? DEFAULT_COLLAPSE_THRESHOLD;
  if (!Number.isFinite(stored) || stored < collapseThreshold || stored > sizes.max) {
    return sizes.default;
  }
  return stored;
}

function collapsedStorageKey(storageKey: string): string {
  return `${storageKey}-collapsed`;
}

function widthStorageKey(storageKey: string): string {
  return `${storageKey}-width`;
}
