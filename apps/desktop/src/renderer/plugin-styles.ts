import { listPluginStylesheets, readPluginStylesheet } from "@promi/client";
import type { CoreConnection, PluginStylesheet } from "@promi/protocol";
import { queryOptions, skipToken } from "@tanstack/react-query";
import { pluginThemeId } from "./workspace-theme.js";
import { useSyncExternalStore } from "react";

/**
 * Recovery switch for app-wide plugin styles. It lives in this browser, not in core, so it still
 * works when a stylesheet makes Settings unusable: `?noPluginStyles=1` in the address turns styles
 * off (and keeps them off) before any plugin CSS loads.
 */
export const PLUGIN_STYLES_OFF_KEY = "promi:plugin-styles-off";
export const PLUGIN_STYLES_OFF_PARAM = "noPluginStyles";
const CHANGED = "promi:plugin-styles-off-changed";

interface FlagStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): FlagStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** Whether plugin styles are off. A truthy `noPluginStyles` address parameter turns them off for good. */
export function pluginStylesOff(search: string, storage: FlagStorage | undefined): boolean {
  const param = new URLSearchParams(search).get(PLUGIN_STYLES_OFF_PARAM);
  if (param !== null && param !== "0" && param !== "false") {
    try {
      storage?.setItem(PLUGIN_STYLES_OFF_KEY, "1");
    } catch {
      // Without storage the parameter still applies to this page load.
    }
    return true;
  }
  try {
    return storage?.getItem(PLUGIN_STYLES_OFF_KEY) === "1";
  } catch {
    return false;
  }
}

export function setPluginStylesOff(off: boolean): void {
  const storage = browserStorage();
  try {
    if (off) storage?.setItem(PLUGIN_STYLES_OFF_KEY, "1");
    else storage?.removeItem(PLUGIN_STYLES_OFF_KEY);
  } catch {
    // Storage can be unavailable; the event still updates this page.
  }
  if (!off && typeof window !== "undefined") {
    // Drop the recovery parameter so it does not turn styles straight back off.
    const url = new URL(window.location.href);
    if (url.searchParams.has(PLUGIN_STYLES_OFF_PARAM)) {
      url.searchParams.delete(PLUGIN_STYLES_OFF_PARAM);
      window.history.replaceState(window.history.state, "", url);
    }
  }
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function usePluginStylesOff(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => pluginStylesOff(window.location.search, browserStorage()),
    () => false,
  );
}

/** Follows the settings revision: enabling, disabling, activating or rolling back a plugin refreshes it. */
export function pluginStylesheetsOptions(connection: CoreConnection | undefined, settingsRevision: number | undefined) {
  return queryOptions({
    queryKey: [
      "core",
      connection?.serverId ?? "pending",
      connection?.httpOrigin ?? "pending",
      "plugin-stylesheets",
      settingsRevision ?? null,
    ] as const,
    queryFn: connection && settingsRevision !== undefined
      ? ({ signal }) => listPluginStylesheets(connection, signal)
      : skipToken,
    staleTime: Infinity,
  });
}

/** Keyed by generation, so changed CSS is fetched afresh and unchanged CSS is reused. */
export function pluginStylesheetEntryOptions(connection: CoreConnection | undefined, stylesheet: PluginStylesheet) {
  return queryOptions({
    queryKey: [
      "core",
      connection?.serverId ?? "pending",
      connection?.httpOrigin ?? "pending",
      "plugin-stylesheet",
      stylesheet.plugin,
      stylesheet.generation,
    ] as const,
    queryFn: connection
      ? ({ signal }) => readPluginStylesheet(connection, stylesheet.plugin, signal)
      : skipToken,
    staleTime: Infinity,
  });
}

/** Selection is local to this device. The core continues to publish every enabled stylesheet. */
export function selectedStylesheet(styles: readonly PluginStylesheet[], selection: string) {
  return styles.find(style => pluginThemeId(style.plugin) === selection);
}
