import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, PanelsTopLeft, Pin, PinOff, Plus, X } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";

import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";

import { Button } from "../components/ui/button.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "../components/ui/context-menu.js";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover.js";
import type { CanvasToolLink } from "./actions.js";
import { moveCanvasTab, shiftCanvasTab } from "./canvas-tab-layout.js";
import { pluginContributionsOptions } from "./plugin-contributions.js";
import {
  canPinCanvasTab,
  canvasTab,
  launchableCanvasTabs,
  type CanvasTab,
  type LaunchableCanvasTab,
} from "./registry.js";

/** Launchers for the thread panels of enabled plugins (plugin host API 2). */
export function usePluginPanelLaunchers(): readonly LaunchableCanvasTab[] {
  const connection = useCoreConnection();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  const contributions = useQuery(pluginContributionsOptions(connection, settingsRevision)).data ?? [];
  const panels = contributions.flatMap((contribution): LaunchableCanvasTab[] =>
    contribution.kind === "threadPanel"
      ? [{
          label: contribution.title,
          description: `From the ${contribution.plugin} plugin`,
          icon: PanelsTopLeft,
          tab: canvasTab({ kind: "plugin_panel", config: { plugin: contribution.plugin, id: contribution.id, title: contribution.title } }),
        }]
      : []);
  return panels;
}

/** Thread panels that declare `tools`, for the transcript's "Open …" links. */
export function usePluginToolLinks(): readonly CanvasToolLink[] {
  const connection = useCoreConnection();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  const contributions = useQuery(pluginContributionsOptions(connection, settingsRevision)).data;
  return useMemo(() => (contributions ?? []).flatMap((contribution): CanvasToolLink[] =>
    contribution.kind === "threadPanel"
      ? contribution.tools.map((tool) => ({
          tool,
          label: `Open ${contribution.title}`,
          request: { kind: "plugin_panel", config: { plugin: contribution.plugin, id: contribution.id, title: contribution.title } },
        }))
      : []), [contributions]);
}

const TAB_DRAG_TYPE = "application/x-promi-canvas-tab";
const MOVE_KEYS = typeof navigator !== "undefined" && /Mac|iPhone|iPad/u.test(navigator.platform) ? "⌥⇧" : "Alt+Shift+";

/**
 * The tab strip. Every tab can be closed (its close button, middle-click or Delete) and moved
 * (drag, or Alt+Shift+Arrow); the plus picker opens or reopens tabs. A tab's context menu repeats
 * these and pins or unpins it for every chat.
 */
export function CanvasTabs({
  tabs,
  activeTabId,
  launchers = launchableCanvasTabs,
  onSelect,
  onClose,
  onOpen,
  onReorder,
  onPin,
}: {
  tabs: readonly CanvasTab[];
  activeTabId?: string;
  /** What the plus picker offers, such as closed default tabs, folders, reviews and plugin panels. */
  launchers?: readonly LaunchableCanvasTab[];
  onSelect(id: string): void;
  onClose(id: string): void;
  onOpen(tab: CanvasTab): void;
  onReorder(tabs: CanvasTab[]): void;
  onPin(id: string, pinned: boolean): void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [drag, setDrag] = useState<{ id: string; beforeId: string | undefined } | undefined>();
  const listRef = useRef<HTMLDivElement>(null);
  const dropIndicator = drag && !dropKeepsOrder(tabs, drag.id, drag.beforeId) ? drag : undefined;

  const focusTab = (id: string | undefined) => {
    if (id === undefined) return;
    requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"] [role="tab"]`)?.focus();
    });
  };
  const closeAndFocusNeighbour = (id: string) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    onClose(id);
    focusTab((tabs[index + 1] ?? tabs[index - 1])?.id);
  };
  const shift = (id: string, offset: -1 | 1) => {
    onReorder(shiftCanvasTab(tabs, id, offset));
    focusTab(id);
  };
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    if (event.key === "Delete") {
      event.preventDefault();
      closeAndFocusNeighbour(id);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const offset = event.key === "ArrowLeft" ? -1 : 1;
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      shift(id, offset);
      return;
    }
    if (event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const index = tabs.findIndex((tab) => tab.id === id);
    focusTab(tabs[index + offset]?.id);
  };

  return (
    <header className="canvas-tabs" data-testid="canvas-tabs">
      <div
        ref={listRef}
        className="canvas-tab-list"
        role="tablist"
        aria-label="Canvas tabs"
        onDragOver={(event) => {
          if (!drag) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const beforeId = tabBeforePointer(event.currentTarget, event.clientX);
          if (beforeId !== drag.beforeId) setDrag({ id: drag.id, beforeId });
        }}
        onDrop={(event) => {
          if (!drag) return;
          event.preventDefault();
          if (!dropKeepsOrder(tabs, drag.id, drag.beforeId)) onReorder(moveCanvasTab(tabs, drag.id, drag.beforeId));
          setDrag(undefined);
        }}
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeTabId;
          const dropSide = dropIndicator?.beforeId === tab.id
            ? "before"
            : dropIndicator && dropIndicator.beforeId === undefined && tab === tabs.at(-1) ? "after" : undefined;
          const pinnable = tab.pinned || canPinCanvasTab(tab);
          return (
            <ContextMenu key={tab.id}>
            <ContextMenuTrigger
              render={<div />}
              className="canvas-tab"
              role="presentation"
              data-tab-id={tab.id}
              data-active={active || undefined}
              data-dragging={drag?.id === tab.id || undefined}
              data-drop={dropSide}
              data-semantic-id="canvas-tab"
              draggable
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData(TAB_DRAG_TYPE, tab.id);
                setDrag({ id: tab.id, beforeId: undefined });
              }}
              onDragEnd={() => setDrag(undefined)}
            >
              <Button
                unstyled
                type="button"
                className="canvas-tab-select"
                role="tab"
                data-testid="canvas-tab"
                data-kind={tab.request.kind}
                data-selected={active}
                aria-selected={active}
                aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Delete"
                title={tab.title}
                onClick={() => onSelect(tab.id)}
                onAuxClick={(event) => {
                  if (event.button === 1) onClose(tab.id);
                }}
                onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => onTabKeyDown(event, tab.id)}
              >
                {tab.pinned ? <Pin className="canvas-tab-pin" aria-label="Pinned" /> : null}
                <span className="canvas-tab-title">{tab.title}</span>
              </Button>
              {/* Only the selected tab shows its close button, which keeps the strip compact. */}
              {active ? (
                <Button
                  unstyled
                  type="button"
                  className="canvas-tab-close"
                  aria-label={`Close ${tab.title}`}
                  title={`Close ${tab.title}`}
                  onClick={() => onClose(tab.id)}
                >
                  <X aria-hidden="true" />
                </Button>
              ) : null}
            </ContextMenuTrigger>
            <ContextMenuContent className="canvas-tab-menu" side="bottom" align="start">
              {pinnable ? (
                <>
                  <ContextMenuItem onClick={() => onPin(tab.id, !tab.pinned)}>
                    {tab.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
                    {tab.pinned ? "Unpin, keep in this chat" : "Pin to all chats"}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                </>
              ) : null}
              <ContextMenuItem disabled={index === 0} onClick={() => shift(tab.id, -1)}>
                <ArrowLeft aria-hidden="true" />
                Move left
                <ContextMenuShortcut>{MOVE_KEYS}←</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem disabled={index === tabs.length - 1} onClick={() => shift(tab.id, 1)}>
                <ArrowRight aria-hidden="true" />
                Move right
                <ContextMenuShortcut>{MOVE_KEYS}→</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => closeAndFocusNeighbour(tab.id)}>
                <X aria-hidden="true" />
                {tab.defaultKey !== undefined ? "Close in all chats" : tab.pinned ? "Close and unpin" : "Close"}
                <ContextMenuShortcut>Del</ContextMenuShortcut>
              </ContextMenuItem>
            </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
      {launchers.length > 0 ? (
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger
            className="canvas-tab-add"
            aria-label="Open canvas tab"
            title="Open canvas tab"
          >
            <Plus aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent
            side="bottom"
            align="end"
            sideOffset={7}
            className="canvas-tab-picker"
          >
            <strong>Open tab</strong>
            {launchers.map(({ label, description, icon: Icon, tab }) => (
              <Button unstyled
                key={tab.id}
                type="button"
                onClick={() => {
                  onOpen(tab);
                  setPickerOpen(false);
                }}
              >
                <Icon aria-hidden="true" />
                <span>
                  <strong>{label}</strong>
                  <small>{description}</small>
                </span>
              </Button>
            ))}
          </PopoverContent>
        </Popover>
      ) : null}
    </header>
  );
}

/** The tab whose left half is past the pointer, so a drop lands before it; none means the end. */
function tabBeforePointer(list: HTMLElement, x: number): string | undefined {
  for (const element of list.querySelectorAll<HTMLElement>("[data-tab-id]")) {
    const bounds = element.getBoundingClientRect();
    if (x < bounds.left + bounds.width / 2) return element.dataset.tabId;
  }
  return undefined;
}

function dropKeepsOrder(tabs: readonly CanvasTab[], id: string, beforeId: string | undefined): boolean {
  const index = tabs.findIndex((tab) => tab.id === id);
  return index < 0 || beforeId === id || beforeId === (tabs[index + 1]?.id);
}
