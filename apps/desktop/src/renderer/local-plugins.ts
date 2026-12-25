import { inspectLocalPlugins } from "@promi/client";
import { queryOptions, skipToken } from "@tanstack/react-query";
import { coreStateKey } from "./app-state-query.js";
import type { CoreConnection, ManagedPlugin, ManagedPluginCopy, PluginState } from "@promi/protocol";

export function localPluginsOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: connection ? [...coreStateKey(connection, "settings"), "local-plugins"] : ["local-plugins", "offline"],
    queryFn: connection ? () => inspectLocalPlugins(connection) : skipToken,
  });
}

export type LocalPluginActionName = "activate" | "rollback" | "restore" | "remove";

export interface LocalPluginControls {
  /** The installed version shown next to the name, for example "v1.2.0". */
  readonly version?: string;
  /** Shown under the description when the plugin is not live, for example "Removed". */
  readonly status?: string;
  /** A checked copy waiting for approval, for example "v1.3.0 is waiting to be activated". */
  readonly waiting?: string;
  /**
   * In display order. `label` names the action in full (tooltip and screen readers); `text` is set
   * only for the one action that shows words, activating a waiting copy. The rest are icon buttons.
   */
  readonly actions: readonly { readonly action: LocalPluginActionName; readonly label: string; readonly text?: string }[];
}

const versionOf = (copy: ManagedPluginCopy | undefined) => copy?.version ? `v${copy.version}` : undefined;
const named = (copy: ManagedPluginCopy | undefined, fallback: string) => versionOf(copy) ?? fallback;

/** A prepared first copy belongs in the same Off list as discovered plugins. */
export function pendingLocalPluginRow(managed: ManagedPlugin, source: string): PluginState | undefined {
  if (managed.current || !managed.pending || managed.enabled) return undefined;
  return {
    id: managed.plugin, name: managed.plugin, source, category: source,
    ...(managed.pending.stylesheet ? { restyles: true } : {}),
    description: managed.pending.stylesheet ? "Changes how Promi looks." : "Ready to turn on.",
    activation: "disabled", preference: "disabled", status: "available",
    installed: false, enabled: false, canDisable: true, configuration: {},
  };
}

/** What Settings shows and offers for a plugin built in this profile. Copies are named by version, never by id. */
export function localPluginControls(plugin: ManagedPlugin): LocalPluginControls {
  const live = plugin.enabled && plugin.current;
  const actions: { action: LocalPluginActionName; label: string; text?: string }[] = [];
  const firstCopy = !plugin.current && plugin.pending;
  if (plugin.current && plugin.pending) {
    const label = `Activate ${named(plugin.pending, "the new copy")}`;
    actions.push({ action: "activate", label, text: label });
  }
  if (live) actions.push({ action: "remove", label: `Remove ${plugin.plugin} (you can restore it)` });
  if (live && plugin.previous) actions.push({ action: "rollback", label: `Roll back to ${named(plugin.previous, "the previous copy")}` });
  if (!plugin.enabled && plugin.current) actions.push({ action: "restore", label: `Restore ${named(plugin.current, plugin.plugin)}` });
  const version = versionOf(plugin.current ?? plugin.pending);
  return {
    ...(version ? { version } : {}),
    ...(live || firstCopy ? {} : { status: plugin.current ? "Removed" : "Not installed yet" }),
    ...(plugin.current && plugin.pending
      ? {
        waiting: `${named(plugin.pending, "A new copy")} is waiting to be activated (checked ${new Date(plugin.pending.preparedAt).toLocaleString()})` +
          (plugin.pending.stylesheet ? ". It restyles Promi's main window." : ""),
      }
      : {}),
    actions,
  };
}
