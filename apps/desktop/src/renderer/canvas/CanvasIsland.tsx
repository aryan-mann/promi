import { ArrowDown, ArrowUp, Bookmark, Layers, Pin, PinOff, Plus, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { PeekIsland, PeekIslandButton, type PeekIslandState } from "../components/PeekIsland.js";
import { Button } from "../components/ui/button.js";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../components/ui/context-menu.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/ui/dropdown-menu.js";
import { shiftCanvasTab } from "./canvas-tab-layout.js";
import { canCloseCanvasTab, canPinCanvasTab, canvasTabIcon, type CanvasTab, type LaunchableCanvasTab } from "./registry.js";

/** Promi is a distinct peek so its pinned selection can be restored in this chat. */
export type CanvasPeek = "canvas" | "promi" | "add";
export const isCanvasPeek = (value: string): value is CanvasPeek => value === "canvas" || value === "promi";
export const isCanvasContentPeek = (peek: CanvasPeek | undefined) => peek === "canvas" || peek === "promi";

/** More buttons than this fold the rest into one stack. */
const MAX_TAB_BUTTONS = 6;

/**
 * The desktop canvas: the island *is* the tab bar. Each open tab is a button (hover to peek it,
 * right-click to pin, move or close); "+" opens anything else, including a closed default tab. The peek shows one tab under a slim header with its title and actions.
 */
export function CanvasIsland({ island, tabs, activeTab, launchers, onSelect, onKeepOpen, onOpen, onClose, onReorder, onPin, page, children, revealed }: {
  island: PeekIslandState<CanvasPeek>;
  tabs: readonly CanvasTab[];
  activeTab: CanvasTab | undefined;
  /** Everything the picker offers, closed default tabs first. */
  launchers: readonly LaunchableCanvasTab[];
  onSelect(id: string): void;
  onKeepOpen(id: string): void;
  onOpen(tab: CanvasTab): void;
  onClose(id: string): void;
  onReorder(tabs: CanvasTab[]): void;
  onPin(id: string, pinned: boolean): void;
  /** The conversation beside the canvas. */
  page: ReactNode;
  /** The active tab's contents. */
  children: ReactNode;
  /** Phones: raised by the composer's right round button. */
  revealed?: boolean;
}) {
  const open = isCanvasContentPeek(island.peek);
  const adding = island.peek === "add";
  const isOpen = (id: string) => tabs.some((tab) => tab.id === id);
  // Only open tabs are on the island; a closed one (default or not) comes back from "+".
  const entries = tabs.map((tab) => ({ tab, open: true }));
  const fresh = launchers.filter(({ tab }) => !isOpen(tab.id));
  const permanentCount = entries.filter(({ tab }) => !canCloseCanvasTab(tab)).length;
  let dismissibleSlots = MAX_TAB_BUTTONS - permanentCount - 1;
  const shown = entries.length > MAX_TAB_BUTTONS
    ? entries.filter(({ tab }) => !canCloseCanvasTab(tab) || dismissibleSlots-- > 0)
    : entries;
  const stacked = entries.filter((entry) => !shown.includes(entry));
  // Phones with nothing open: raising the island goes straight to a roomy picker, no "+" first.
  const launchpad = revealed !== undefined && tabs.length === 0 && fresh.length > 0;
  const { peek, open: openPeek } = island;
  useEffect(() => { if (launchpad && revealed && peek === undefined) openPeek("add"); }, [launchpad, revealed, peek, openPeek]);

  // Hover peeks; a mouse click pins the peek open, and a second click closes it.
  const pin = (id: "add") => { if (island.pinned && island.peek === id) island.close(); else { island.open(id); island.setPinned(true); } };
  const tabButton = ({ tab, open: tabOpen }: { tab: CanvasTab; open: boolean }) => {
    const Icon = canvasTabIcon(tab);
    const active = open && activeTab?.id === tab.id;
    const index = tabs.findIndex((candidate) => candidate.id === tab.id);
    const pinnable = tab.pinned || canPinCanvasTab(tab);
    const closable = canCloseCanvasTab(tab);
    return <ContextMenu key={tab.id}>
      <ContextMenuTrigger render={<div />} className="canvas-island-tab" data-open={tabOpen} data-semantic-id="canvas-tab"
        data-preview={tab.preview} onDoubleClick={tab.preview ? () => onKeepOpen(tab.id) : undefined}>
        <PeekIslandButton label={tab.title} kind={tab.request.kind} testId="canvas-tab" active={active} pinned={island.pinned}
          // Hovering peeks a tab that is open; a closed default tab opens on click.
          onHover={() => { if (tabOpen) island.hoverOpen(tab.request.kind === "promi" ? "promi" : "canvas", () => onSelect(tab.id)); }}
          onClick={() => { if (active) island.close(); else onOpen(tab); }}
          // A mouse click keeps the tab open (pins it); clicking the pinned tab again closes it.
          onActivate={() => { if (active && tab.preview) return; if (active && island.pinned) island.close(); else { onOpen(tab); island.setPinned(true); } }}>
          <Icon aria-hidden="true" />
        </PeekIslandButton>
        {tabOpen && closable ? <button type="button" className="canvas-island-tab-close" aria-label={`Close ${tab.title}`} title={`Close ${tab.title}`}
          onClick={() => onClose(tab.id)}><X aria-hidden="true" /></button> : null}
      </ContextMenuTrigger>
      {tabOpen ? <ContextMenuContent side="left" align="start">
        {pinnable ? <>
          <ContextMenuItem onClick={() => onPin(tab.id, !tab.pinned)}>
            {tab.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
            {tab.pinned ? "Unpin, keep in this chat" : "Show in every chat"}
          </ContextMenuItem>
          <ContextMenuSeparator />
        </> : null}
        <ContextMenuItem disabled={index <= 0} onClick={() => onReorder(shiftCanvasTab(tabs, tab.id, -1))}><ArrowUp aria-hidden="true" />Move up</ContextMenuItem>
        <ContextMenuItem disabled={index === tabs.length - 1} onClick={() => onReorder(shiftCanvasTab(tabs, tab.id, 1))}><ArrowDown aria-hidden="true" />Move down</ContextMenuItem>
        {closable ? <>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => onClose(tab.id)}><X aria-hidden="true" />
            {tab.defaultKey !== undefined ? "Close in all chats" : tab.pinned ? "Close and unpin" : "Close"}
          </ContextMenuItem>
        </> : null}
      </ContextMenuContent> : null}
    </ContextMenu>;
  };

  const closeLabel = activeTab && (canCloseCanvasTab(activeTab) ? `Close ${activeTab.title}` : `Collapse ${activeTab.title}`);
  return <>
    <div className="canvas-island-page">{page}</div>
    <PeekIsland state={island} side="right" label="Canvas" panelLabel={adding ? launchpad ? "Open alongside this chat" : "Open" : activeTab?.title ?? "Canvas"} keepMounted
      panelId={open ? activeTab?.id : undefined} semanticId="canvas-island" testId="canvas-rail" id="mobile-canvas-island" revealed={revealed}
      title={!adding && activeTab?.preview ? <span className="canvas-preview-name" title="Temporary preview">{activeTab.title}</span> : undefined}
      actions={activeTab?.preview && !adding ? <Button unstyled type="button" className="peek-island-action"
        aria-label="Keep open" title="Keep open in this chat" onClick={() => onKeepOpen(activeTab.id)}>
        <Bookmark aria-hidden="true" />
      </Button> : activeTab && !adding && activeTab.request.kind !== "file" ? <Button unstyled type="button" className="peek-island-action" aria-label={closeLabel}
        title={closeLabel} onClick={() => { if (canCloseCanvasTab(activeTab)) onClose(activeTab.id); else island.close(); }}><X aria-hidden="true" /></Button> : null}
      buttons={<>
        {shown.map(tabButton)}
        {stacked.length > 0 ? <DropdownMenu>
          <DropdownMenuTrigger className="utility-button peek-island-button canvas-island-stack" aria-label={`${stacked.length} more tabs`}
            title={`${stacked.length} more`} data-active={stacked.some(({ tab }) => open && tab.id === activeTab?.id)}>
            <Layers aria-hidden="true" /><span className="canvas-island-count">{stacked.length}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="left" align="center" sideOffset={14} className="canvas-island-menu">
            {stacked.map(({ tab }) => {
              const Icon = canvasTabIcon(tab);
              return <DropdownMenuItem key={tab.id} onClick={() => onOpen(tab)}><Icon aria-hidden="true" />{tab.title}</DropdownMenuItem>;
            })}
          </DropdownMenuContent>
        </DropdownMenu> : null}
        {fresh.length > 0 && !launchpad ? <>
          {shown.length || stacked.length ? <span className="peek-island-divider" aria-hidden="true" /> : null}
          {/* "+" peeks what can be opened; picking one adds it as a tab above and shows it. */}
          <PeekIslandButton label="Open something" active={adding} pinned={island.pinned} testId="canvas-add"
            onHover={() => island.hoverOpen("add")} onClick={() => island.toggle("add")} onActivate={() => pin("add")}>
            <Plus aria-hidden="true" />
          </PeekIslandButton>
        </> : null}
      </>}
      contentKey={adding ? "add" : "canvas"}>
      <div className="canvas-island-view" hidden={adding}>{children}</div>
      {adding ? <div className="canvas-island-add" role="list" data-launchpad={launchpad || undefined}>
        {fresh.map(({ label, description, icon: Icon, tab }) => <button key={tab.id} type="button" role="listitem"
          className="canvas-island-add-row" onClick={() => onOpen(tab)}>
          <span className="canvas-island-add-icon"><Icon aria-hidden="true" /></span>
          <span className="canvas-island-menu-text"><span>{label}</span><small>{description}</small></span>
        </button>)}
      </div> : null}
    </PeekIsland>
  </>;
}
