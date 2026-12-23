import { useMemo } from "react";
import { z } from "zod";

import { createDevicePreference } from "../device-preference.js";
import { canvasTab, canPinCanvasTab, defaultCanvasTab, type CanvasTab } from "./registry.js";
import {
  canvasConfigSchemas,
  defaultCanvasTabKeys,
  type CanvasRequest,
  type DefaultCanvasTabKey,
} from "./types.js";

/**
 * The tabs this device shows in every chat, and in what order: the default tabs (Project, Todo,
 * Workspace) unless closed, permanent Promi, and the tabs the user pinned. Closing Todo in one chat closes it
 * everywhere until it is reopened from the tab picker; pinning a file shows it in every chat.
 * Other tabs, and where they sit, belong to their chat.
 */
export interface CanvasTabLayout {
  /**
   * Default keys (every one exactly once; closed ones keep their place for when they come back)
   * and the ids of pinned tabs.
   */
  readonly order: readonly string[];
  readonly closed: readonly DefaultCanvasTabKey[];
  readonly pinned: readonly CanvasRequest[];
}

export const initialCanvasTabLayout: CanvasTabLayout = {
  order: defaultCanvasTabKeys,
  closed: [],
  pinned: [],
};

const MAX_PINNED_TABS = 24;

const storedLayoutSchema = z.object({
  order: z.array(z.string().max(4_200)).max(64),
  closed: z.array(z.string()).max(32),
  pinned: z.array(z.object({ kind: z.string(), config: z.unknown() })).max(MAX_PINNED_TABS).optional(),
});

function isDefaultKey(value: string): value is DefaultCanvasTabKey {
  return (defaultCanvasTabKeys as readonly string[]).includes(value);
}

/** A stored pinned tab, or nothing when its kind cannot be pinned or its config is no longer valid. */
function pinnedRequest(stored: { kind: string; config: unknown }): CanvasRequest | undefined {
  if (!Object.hasOwn(canvasConfigSchemas, stored.kind)) return undefined;
  const kind = stored.kind as keyof typeof canvasConfigSchemas;
  const config = canvasConfigSchemas[kind].safeParse(stored.config);
  if (!config.success) return undefined;
  const request = { kind, config: config.data } as CanvasRequest;
  return canPinCanvasTab(canvasTab(request)) ? request : undefined;
}

/** Reads a stored layout, keeping known entries once and adding default keys it does not mention. */
export function parseCanvasTabLayout(stored: string | null): CanvasTabLayout {
  if (!stored) return initialCanvasTabLayout;
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return initialCanvasTabLayout;
  }
  const parsed = storedLayoutSchema.safeParse(value);
  if (!parsed.success) return initialCanvasTabLayout;
  const pinned = new Map<string, CanvasRequest>();
  for (const stored of parsed.data.pinned ?? []) {
    const request = pinnedRequest(stored);
    if (request) pinned.set(canvasTab(request).id, request);
  }
  const order = [...new Set(parsed.data.order.filter((entry) => isDefaultKey(entry) || pinned.has(entry)))];
  for (const key of defaultCanvasTabKeys) if (!order.includes(key)) order.push(key);
  for (const id of pinned.keys()) if (!order.includes(id)) order.push(id);
  return {
    order,
    closed: [...new Set(parsed.data.closed.filter(isDefaultKey).filter((key) => key !== "promi"))],
    pinned: order.flatMap((entry) => pinned.get(entry) ?? []),
  };
}

// The stored text is the snapshot, so React sees a stable value until it actually changes.
const storedLayout = createDevicePreference<string>(
  "promi-canvas-tab-layout",
  (stored) => stored ?? "",
  (value) => value,
);

export function readCanvasTabLayout(): CanvasTabLayout {
  return parseCanvasTabLayout(storedLayout.get());
}

export function useCanvasTabLayout(): CanvasTabLayout {
  const stored = storedLayout.use();
  return useMemo(() => parseCanvasTabLayout(stored), [stored]);
}

export function saveCanvasTabLayout(layout: CanvasTabLayout): void {
  storedLayout.set(JSON.stringify(layout));
}

/** The layout entry of a tab shown in every chat, or nothing for a tab that belongs to its chat. */
export function deviceTabKey(tab: CanvasTab): string | undefined {
  return tab.defaultKey ?? (tab.pinned ? tab.id : undefined);
}

/** The tabs this device shows in every chat, in its order, for the current project. */
function deviceTabs(layout: CanvasTabLayout, projectId: string | undefined): CanvasTab[] {
  return layout.order.flatMap((entry) => {
    if (isDefaultKey(entry)) {
      if (entry !== "promi" && layout.closed.includes(entry)) return [];
      return defaultCanvasTab(entry, projectId) ?? [];
    }
    const request = layout.pinned.find((candidate) => canvasTab(candidate).id === entry);
    return request ? [{ ...canvasTab(request), pinned: true }] : [];
  });
}

/**
 * The tabs a chat's canvas shows. Device tabs (open defaults and pinned tabs) appear in the device
 * order; ones the device no longer shows (closed defaults, unpinned tabs, another project's
 * overview) are dropped, except that a chat keeps a tab it had opened itself before it was pinned.
 * The chat's own tabs stay right after the device tab they followed, or at the front if they came
 * first, so they move along when device tabs are reordered.
 */
export function arrangeCanvasTabs(
  tabs: readonly CanvasTab[],
  layout: CanvasTabLayout,
  projectId: string | undefined,
): CanvasTab[] {
  const wanted = deviceTabs(layout, projectId);
  const openedHere = new Set<string>();
  const leading: CanvasTab[] = [];
  const followers = new Map<string, CanvasTab[]>();
  let anchor: string | undefined;
  for (const tab of tabs) {
    const device = wanted.find((candidate) => candidate.id === tab.id);
    if (device) {
      anchor = device.id;
      if (device.pinned && (tab.openedHere || deviceTabKey(tab) === undefined)) openedHere.add(tab.id);
      continue;
    }
    let own: CanvasTab | undefined = deviceTabKey(tab) === undefined ? tab : undefined;
    if (!own && tab.pinned && tab.openedHere) {
      const { pinned: _pinned, openedHere: _openedHere, ...unpinned } = tab;
      own = unpinned;
    }
    if (!own) continue;
    if (anchor === undefined) leading.push(own);
    else followers.set(anchor, [...followers.get(anchor) ?? [], own]);
  }
  return [
    ...leading,
    ...wanted.flatMap((tab) => [
      openedHere.has(tab.id) ? { ...tab, openedHere: true as const } : tab,
      ...followers.get(tab.id) ?? [],
    ]),
  ];
}

/**
 * The device layout after the user rearranged a chat's tabs: device tabs shown there take that
 * order among themselves, while ones it does not show (closed, or Project outside a project) keep
 * their place.
 */
export function layoutWithTabOrder(layout: CanvasTabLayout, tabs: readonly CanvasTab[]): CanvasTabLayout {
  const shown = tabs.flatMap((tab) => deviceTabKey(tab) ?? []).filter((key) => layout.order.includes(key));
  let next = 0;
  const order = layout.order.map((key) => {
    if (!shown.includes(key)) return key;
    const replacement = shown[next] ?? key;
    next += 1;
    return replacement;
  });
  return { ...layout, order };
}

/**
 * The device layout with a chat's tab pinned, placed in the device order where it sits among
 * that chat's device tabs.
 */
export function layoutWithPinnedTab(
  layout: CanvasTabLayout,
  tabs: readonly CanvasTab[],
  id: string,
): CanvasTabLayout {
  const index = tabs.findIndex((tab) => tab.id === id);
  const tab = tabs[index];
  if (!tab || !canPinCanvasTab(tab) || layout.order.includes(id)) return layout;
  if (layout.pinned.length >= MAX_PINNED_TABS) return layout;
  const keys = (from: readonly CanvasTab[]) => from.flatMap((candidate) => deviceTabKey(candidate) ?? []);
  const before = keys(tabs.slice(0, index)).at(-1);
  const after = keys(tabs.slice(index + 1)).at(0);
  const order = [...layout.order];
  const position = before !== undefined
    ? order.indexOf(before) + 1
    : after !== undefined ? order.indexOf(after) : order.length;
  order.splice(position, 0, id);
  return { ...layout, order, pinned: [...layout.pinned, tab.request] };
}

export function layoutWithoutPinnedTab(layout: CanvasTabLayout, id: string): CanvasTabLayout {
  if (!layout.order.includes(id) || isDefaultKey(id)) return layout;
  return {
    ...layout,
    order: layout.order.filter((entry) => entry !== id),
    pinned: layout.pinned.filter((request) => canvasTab(request).id !== id),
  };
}

/** Moves a tab before another one, or to the end when there is no tab to put it before. */
export function moveCanvasTab(
  tabs: readonly CanvasTab[],
  id: string,
  beforeId: string | undefined,
): CanvasTab[] {
  const moving = tabs.find((tab) => tab.id === id);
  if (!moving || id === beforeId) return [...tabs];
  const rest = tabs.filter((tab) => tab.id !== id);
  const index = beforeId === undefined ? -1 : rest.findIndex((tab) => tab.id === beforeId);
  rest.splice(index < 0 ? rest.length : index, 0, moving);
  return rest;
}

/** Moves a tab one place left or right; the ends stay put. */
export function shiftCanvasTab(tabs: readonly CanvasTab[], id: string, offset: -1 | 1): CanvasTab[] {
  const index = tabs.findIndex((tab) => tab.id === id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= tabs.length) return [...tabs];
  return moveCanvasTab(tabs, id, offset < 0 ? tabs[target]?.id : tabs[target + 1]?.id);
}
