import { closeMcpApp, markCanvasPresentationOpened, resolveSessionFile } from "@promi/client";
import type { CanvasPresentation } from "@promi/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { useMobileLayout } from "../use-mobile-layout.js";
import { SidebarVisibilityProvider, useSidebarVisible } from "../components/Sidebar.js";
import { usePeekIsland, usePhoneIslandReveal } from "../components/PeekIsland.js";
import { documentDraftKey, documentDrafts } from "./document-drafts.js";
import { Promi } from "../components/Promi.js";
import { CanvasIsland, isCanvasContentPeek, isCanvasPeek, type CanvasPeek } from "./CanvasIsland.js";
import { Button } from "../components/ui/button.js";
import { toast } from "../components/ui/toast.js";
import { SessionMemoryCache } from "../session-memory-cache.js";
import { CanvasActionsProvider, type CanvasActions } from "./actions.js";
import { usePluginPanelLaunchers, usePluginToolLinks } from "./CanvasTabs.js";
import { useWorkspaceNavigation } from "../components/WorkspaceNavigation.js";
import { subscribeCanvasRequests, takeCanvasRequests } from "./pending-canvas-requests.js";
import { canvasPresentationDelivery } from "./presentation-delivery.js";
import {
  arrangeCanvasTabs,
  deviceTabKey,
  layoutWithPinnedTab,
  layoutWithoutPinnedTab,
  layoutWithTabOrder,
  readCanvasTabLayout,
  saveCanvasTabLayout,
  useCanvasTabLayout,
  type CanvasTabLayout,
} from "./canvas-tab-layout.js";
import {
  CanvasContent,
  canCloseCanvasTab,
  canvasTab,
  defaultCanvasTab,
  defaultCanvasTabLauncher,
  launchableCanvasTabs,
  type CanvasTab,
  type LaunchableCanvasTab,
} from "./registry.js";
import { presentedItemRequest } from "./types.js";
import { usePanelFullscreen } from "../components/panel-fullscreen.js";
import { fileContentOptions } from "./file-queries.js";
import { useComputerLaunchers } from "./computer-launchers.js";

interface CanvasSessionSnapshot {
  readonly tabs: readonly CanvasTab[];
  readonly activeTabId: string;
}

const canvasSessionSnapshots = new SessionMemoryCache<CanvasSessionSnapshot>(5);

export function CanvasWorkspace({
  sessionId,
  projectId,
  projectRoute = false,
  projectViewRevision = 0,
  children,
  presentations,
  placement = "side",
  promiAvailable = false,
}: {
  sessionId?: string;
  projectId?: string;
  projectRoute?: boolean;
  projectViewRevision?: number;
  children: ReactNode;
  /** The core's presented items; undefined until app state has loaded. */
  presentations?: readonly CanvasPresentation[] | undefined;
  /** Side is the resizable panel; overlay shows opened items over a fullscreen conversation. */
  placement?: CanvasPlacement;
  promiAvailable?: boolean;
}) {
  if (!sessionId) return children;
  return (
    <CanvasSession
      key={sessionId}
      sessionId={sessionId}
      projectId={projectId}
      projectRoute={projectRoute}
      projectViewRevision={projectViewRevision}
      presentations={presentations}
      placement={placement}
      promiAvailable={promiAvailable && placement === "side"}
    >
      {children}
    </CanvasSession>
  );
}

export type CanvasPlacement = "side" | "overlay";

/** Plus-picker entries: closed default tabs first, in their usual order, then the other kinds. */
export function canvasTabLaunchers(
  layout: CanvasTabLayout,
  projectId: string | undefined,
  pluginPanels: readonly LaunchableCanvasTab[],
): LaunchableCanvasTab[] {
  const reopen = layout.order.flatMap((entry) => {
    const key = layout.closed.find((closed) => closed === entry);
    if (key === undefined) return [];
    const tab = defaultCanvasTab(key, projectId);
    const launcher = tab && defaultCanvasTabLauncher(tab);
    return launcher ? [launcher] : [];
  });
  return [...reopen, ...launchableCanvasTabs, ...pluginPanels];
}

function CanvasSession({
  sessionId,
  projectId,
  projectRoute,
  projectViewRevision,
  children,
  presentations,
  placement,
  promiAvailable,
}: {
  sessionId: string;
  projectId?: string;
  projectRoute: boolean;
  projectViewRevision: number;
  children: ReactNode;
  presentations: readonly CanvasPresentation[] | undefined;
  placement: CanvasPlacement;
  promiAvailable: boolean;
}) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const pluginPanelLaunchers = usePluginPanelLaunchers();
  const computerLaunchers = useComputerLaunchers();
  const toolLinks = usePluginToolLinks();
  const mobile = useMobileLayout();
  const { canvasOpen, setCanvasOpen } = useWorkspaceNavigation();
  const initialSnapshot = useRef(canvasSessionSnapshots.get(sessionId)).current;
  // This chat's tabs in its order. Default and pinned tabs come and go with this device's layout.
  const [tabs, setTabs] = useState<CanvasTab[]>(() => [...initialSnapshot?.tabs ?? []]);
  const layout = useCanvasTabLayout();
  const visibleTabs = useMemo(() => arrangeCanvasTabs(tabs, layout, projectId)
    .filter((tab) => promiAvailable || tab.request.kind !== "promi"), [tabs, layout, projectId, promiAvailable]);
  const visibleTabsRef = useRef(visibleTabs);
  visibleTabsRef.current = visibleTabs;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  // Several tabs can open in one tick, so changes start from the latest tabs and saved layout.
  const updateTabs = useCallback((change: (current: CanvasTab[]) => CanvasTab[]) => {
    setTabs((current) => change(arrangeCanvasTabs(current, readCanvasTabLayout(), projectIdRef.current)));
  }, []);
  const [activeTabId, setActiveTabId] = useState(
    () => projectRoute && projectId ? `project:${projectId}` : initialSnapshot?.activeTabId ?? "",
  );
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const launchers = useMemo(
    () => canvasTabLaunchers(layout, projectId, [...pluginPanelLaunchers, ...computerLaunchers])
      .filter(({ tab }) => promiAvailable || tab.request.kind !== "promi"),
    [layout, pluginPanelLaunchers, computerLaunchers, projectId, promiAvailable],
  );
  const [overlayOpen, setOverlayOpen] = useState(false);
  // Docking belongs to this chat, unlike the shared tab layout. The old device-wide preference
  // has no owning chat, so do not restore it into any chat.
  const island = usePeekIsland<CanvasPeek>({ storageKey: `promi-canvas-pinned:${sessionId}`, isPeek: isCanvasPeek });
  // Keep a saved selection dormant when its Promi tab is unavailable.
  const shownIsland = island.peek === "promi" && !visibleTabs.some((tab) => tab.request.kind === "promi") ? { ...island, peek: undefined, pinned: false } : island;
  const selectedId = shownIsland.peek === "promi" ? "promi" : activeTabId;
  // Promi is a permanent shortcut, not a fallback document.
  const activeTab = visibleTabs.find((tab) => tab.id === selectedId &&
    (tab.request.kind !== "promi" || shownIsland.peek === "promi")) ?? visibleTabs.find(canCloseCanvasTab);
  usePhoneIslandReveal(island, mobile, canvasOpen, setCanvasOpen);
  const keepOpen = useCallback((id: string) => {
    setTabs(current => current.map(tab => tab.id === id && tab.preview ? { ...tab, preview: undefined } : tab));
  }, []);
  useEffect(() => {
    if (!activeTab?.preview || activeTab.request.kind !== "file") return;
    const key = documentDraftKey(sessionId, activeTab.request.config.path);
    const retainDraft = () => { if (documentDrafts.get(key)) keepOpen(activeTab.id); };
    retainDraft();
    return documentDrafts.subscribe(key, retainDraft);
  }, [activeTab, sessionId, keepOpen]);
  const previewId = shownIsland.peek === "canvas" && (!mobile || canvasOpen) ? activeTab?.id : undefined;
  useEffect(() => {
    // Only newly opened link tabs are temporary. Docking or editing keeps them in this chat.
    for (const tab of tabs) {
      if (!tab.preview || tab.request.kind !== "file") continue;
      const selected = tab.id === previewId;
      if (selected && !shownIsland.pinned) continue;
      const keep = selected || documentDrafts.get(documentDraftKey(sessionId, tab.request.config.path));
      if (keep) keepOpen(tab.id);
      else setTabs(current => current.filter(item => item !== tab));
    }
  }, [tabs, previewId, shownIsland.pinned, sessionId, keepOpen]);

  const islandOpen = island.open;
  // Something opening a tab shows it; on a phone that raises the island too.
  const openIsland = useCallback((peek: CanvasPeek) => {
    islandOpen(peek);
    if (mobile) setCanvasOpen(true);
  }, [islandOpen, mobile, setCanvasOpen]);

  useEffect(() => {
    if (!projectRoute || !projectId) return;
    setActiveTabId(`project:${projectId}`);
  }, [projectRoute, projectId, projectViewRevision]);

  const openTab = useCallback((tab: CanvasTab) => {
    // A new presentation can point to the already-visible tab, with no visibility transition.
    if (connection && tab.request.kind === "file") {
      const { queryKey } = fileContentOptions(connection, sessionId, tab.request.config.path);
      void queryClient.invalidateQueries({ queryKey, exact: true });
    }
    // Reopening a default tab brings it back in every chat, in the place it had before.
    const saved = readCanvasTabLayout();
    if (tab.defaultKey !== undefined && saved.closed.includes(tab.defaultKey)) {
      saveCanvasTabLayout({ ...saved, closed: saved.closed.filter((key) => key !== tab.defaultKey) });
    }
    updateTabs((current) => {
      const existing = current.find(candidate => candidate.id === tab.id);
      if (!existing) return [...current, tab];
      // A presentation or explicit open takes ownership of a preview.
      if (existing.preview && !tab.preview) return current.map(item => item === existing ? tab : item);
      return current;
    });
    setActiveTabId(tab.id);
    setOverlayOpen(true);
    openIsland(tab.request.kind === "promi" ? "promi" : "canvas");
  }, [connection, sessionId, queryClient, updateTabs, openIsland]);

  const openCanvas: CanvasActions["open"] = useCallback((request) => {
    openTab(canvasTab(request));
  }, [openTab]);

  const setDocked = island.setPinned;
  const openPath: CanvasActions["openPath"] = useCallback((path, origin = "chat") => {
    if (!connection) {
      toast.add({
        title: "Could not open path",
        description: "Promi is reconnecting. Try again in a moment.",
        type: "error",
        timeout: 3_000,
      });
      return;
    }
    void resolveSessionFile(connection, sessionId, path)
      .then((entry) => {
        const tab = canvasTab(entry.kind === "directory"
          ? { kind: "file_tree", config: { path: entry.path } }
          : { kind: "file", config: { path: entry.path } });
        // A link from the transcript previews a different document, not a request to dock it.
        // Following links within a pinned document keeps its pane in place.
        if (origin === "chat" && activeTabIdRef.current !== tab.id) setDocked(false);
        openTab(origin === "chat" && entry.kind === "file" && placement === "side"
          ? { ...tab, preview: true } : tab);
      })
      .catch((error: unknown) => {
        toast.add({
          title: "Couldn’t open path",
          description: (
            <>
              {error instanceof Error ? error.message : "The path is unavailable."}
              <code className="toast-path">{path}</code>
            </>
          ),
          type: "error",
          timeout: 8_000,
        });
      });
  }, [connection, openTab, sessionId, setDocked, placement]);

  const replaceCanvas: CanvasActions["replace"] = useCallback((currentRequest, replacement) => {
    const currentTab = canvasTab(currentRequest);
    const replacementTab = canvasTab(replacement);
    updateTabs((current) => current
      .filter((tab) => tab.id !== replacementTab.id || tab.id === currentTab.id)
      .map((tab) => tab.id === currentTab.id ? replacementTab : tab));
    setActiveTabId(replacementTab.id);
    setOverlayOpen(true);
    openIsland("canvas");
  }, [updateTabs, openIsland]);

  // Each presented item opens once. Recording it in the core keeps a closed tab closed after a
  // reload or in another window; the page-level record covers this canvas remounting.
  useEffect(() => {
    if (!presentations) return;
    for (const presentation of canvasPresentationDelivery.take(sessionId, presentations)) {
      openTab(canvasTab(presentedItemRequest(presentation.item)));
      if (presentation.openedAt === undefined && connection) {
        void markCanvasPresentationOpened(connection, sessionId, presentation.id).catch(() => undefined);
      }
    }
  }, [connection, openTab, presentations, sessionId]);

  // Tabs requested from outside this chat's canvas, such as a plugin's sidebar entry.
  useEffect(() => {
    const drain = () => {
      for (const request of takeCanvasRequests(sessionId)) openCanvas(request);
    };
    drain();
    return subscribeCanvasRequests(drain);
  }, [openCanvas, sessionId]);

  const actions = useMemo<CanvasActions>(
    () => ({ sessionId, toolLinks, open: openCanvas, openPath, replace: replaceCanvas }),
    [openCanvas, openPath, replaceCanvas, sessionId, toolLinks],
  );

  useEffect(
    () => () => {
      canvasSessionSnapshots.set(sessionId, {
        tabs: visibleTabsRef.current.filter(tab => !tab.preview || (tab.request.kind === "file" &&
          documentDrafts.get(documentDraftKey(sessionId, tab.request.config.path)))),
        activeTabId: activeTabIdRef.current,
      });
    },
    [sessionId],
  );

  const closeTab = useCallback(
    (id: string) => {
      const index = visibleTabs.findIndex((tab) => tab.id === id);
      const closing = visibleTabs[index];
      if (!closing || !canCloseCanvasTab(closing)) return;
      // Closing an MCP App's tab ends its adapter session, like closing its window would.
      if (closing.request.kind === "mcp_app" && connection) {
        void closeMcpApp(connection, sessionId, closing.request.config.appId).catch(() => undefined);
      }
      const remaining = visibleTabs.filter((tab) => tab.id !== id);
      setTabs(remaining);
      // A closed default tab stays closed in every chat on this device until it is reopened.
      // Closing a pinned tab unpins it: it leaves the chats it was pinned into.
      const defaultKey = closing.defaultKey;
      const saved = readCanvasTabLayout();
      if (defaultKey !== undefined && !saved.closed.includes(defaultKey)) {
        saveCanvasTabLayout({ ...saved, closed: [...saved.closed, defaultKey] });
      } else if (closing.pinned) {
        saveCanvasTabLayout(layoutWithoutPinnedTab(saved, id));
      }
      if (activeTab?.id !== id) return;
      const next = remaining.slice(index).find(canCloseCanvasTab) ?? remaining.slice(0, index).findLast(canCloseCanvasTab);
      setActiveTabId(next?.id ?? "");
      if (!next && island.peek === "canvas") {
        island.close();
        if (mobile) setCanvasOpen(false);
      }
    },
    [activeTab?.id, connection, sessionId, visibleTabs, island, mobile, setCanvasOpen],
  );

  const reorderTabs = useCallback((next: CanvasTab[]) => {
    setTabs(next);
    if (next.some((tab) => deviceTabKey(tab) !== undefined)) {
      saveCanvasTabLayout(layoutWithTabOrder(readCanvasTabLayout(), next));
    }
  }, []);

  // Pinning shows the tab in every chat on this device; unpinning keeps it only in this chat.
  const pinTab = useCallback((id: string, pinned: boolean) => {
    const saved = readCanvasTabLayout();
    if (pinned) {
      saveCanvasTabLayout(layoutWithPinnedTab(saved, visibleTabs, id));
      return;
    }
    setTabs(visibleTabs.map((tab) => {
      if (tab.id !== id) return tab;
      const { pinned: _pinned, openedHere: _openedHere, ...unpinned } = tab;
      return unpinned;
    }));
    saveCanvasTabLayout(layoutWithoutPinnedTab(saved, id));
  }, [visibleTabs]);

  const overlay = usePanelFullscreen(placement === "overlay" && overlayOpen ? activeTab?.id : undefined);
  if (placement === "overlay") {
    const closeOverlay = <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Close"
      title="Close"
      onClick={() => setOverlayOpen(false)}
    >
      <X aria-hidden="true" />
    </Button>;
    return (
      <CanvasActionsProvider value={actions}>
        <div className="canvas-workspace overlay-placement" data-canvas-open={overlayOpen && activeTab ? "true" : undefined}>{children}</div>
          <aside className="canvas-overlay" aria-label={activeTab?.title ?? "Canvas"} data-semantic-id="canvas-overlay" data-fullscreen={overlay.fullscreen || undefined}
            style={{ display: overlayOpen && activeTab ? undefined : "none" }}>
            <header className="canvas-overlay-head">
              <span className="canvas-overlay-title">{activeTab?.title}</span>
              {overlay.toggle}
              {closeOverlay}
            </header>
            <div className="canvas-content">
              {visibleTabs.map((tab) => <CanvasTabPanel key={tab.id} tab={tab} selected={overlayOpen && tab.id === activeTab?.id} />)}
            </div>
          </aside>
      </CanvasActionsProvider>
    );
  }

  const canvasContent = (
    <div className="canvas-content">
      {visibleTabs.map((tab) => <CanvasTabPanel key={tab.id} tab={tab} selected={tab.id === activeTab?.id} />)}
      {!activeTab ? (
        <div className="canvas-empty canvas-launchpad" data-semantic-id="canvas-launchpad">
          <Promi mode="idle" size={88} />
          <strong>Open alongside this chat</strong>
          <div className="canvas-launchpad-grid">
            {launchers.map(({ label, description, icon: Icon, tab }, index) => (
              <button key={tab.id} type="button" className="canvas-launchpad-tile" onClick={() => openTab(tab)}
                style={{ "--stagger": `${Math.min(index, 10) * 35}ms` } as CSSProperties}>
                <span className="canvas-launchpad-icon"><Icon aria-hidden="true" /></span>
                <span className="canvas-launchpad-text"><span>{label}</span><small>{description}</small></span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <CanvasActionsProvider value={actions}>
      <div className="canvas-workspace canvas-island-host" data-testid="canvas-workspace" data-semantic-id="canvas-workspace">
        <CanvasIsland island={shownIsland} tabs={visibleTabs} activeTab={activeTab} launchers={launchers}
          onSelect={setActiveTabId} onKeepOpen={keepOpen} onOpen={openTab} onClose={closeTab} onReorder={reorderTabs} onPin={pinTab} page={children}
          revealed={mobile ? canvasOpen : undefined}>
          <SidebarVisibilityProvider visible={isCanvasContentPeek(shownIsland.peek) && (!mobile || canvasOpen)}>
            <aside className="canvas" aria-label="Canvas" data-testid="canvas" data-semantic-id="canvas">{canvasContent}</aside>
          </SidebarVisibilityProvider>
        </CanvasIsland>
      </div>
    </CanvasActionsProvider>
  );
}

function CanvasTabPanel({ tab, selected }: { tab: CanvasTab; selected: boolean }) {
  const visible = useSidebarVisible() && selected;
  return <div className="canvas-tab-panel" role="tabpanel" aria-label={tab.title} hidden={!visible}
    data-testid="canvas-tab-panel" data-kind={tab.request.kind} data-selected={selected}>
    <CanvasContent request={tab.request} visible={visible} />
  </div>;
}
