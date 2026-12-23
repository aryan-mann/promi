import type { CoreConnection, PluginContribution, PluginReferences } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";

import { settingsStateOptions } from "../app-state-query.js";
import { pluginContributionsOptions } from "../canvas/plugin-contributions.js";
import { canvasRequest } from "../canvas/types.js";

export type PluginReference = PluginReferences["items"][number] & {
  uri: string;
  panel: Extract<PluginContribution, { kind: "threadPanel" }>;
};

type ReferenceIndex = ReadonlyMap<string, PluginReference>;
// Query selectors run per observer. Index each immutable catalogue just once, not per transcript link.
const indexes = new WeakMap<readonly PluginContribution[], ReferenceIndex>();
export function pluginReferences(pages: readonly PluginContribution[]): ReferenceIndex {
  const cached = indexes.get(pages);
  if (cached) return cached;
  const index = new Map<string, PluginReference>();
  for (const panel of pages) {
    if (panel.kind !== "threadPanel" || !panel.references) continue;
    for (const item of panel.references.items) {
      const uri = `${panel.references.scheme}://${item.id}`;
      index.set(uri, { ...item, uri, panel });
    }
  }
  indexes.set(pages, index);
  return index;
}

const empty: ReferenceIndex = new Map();
const settingsRevision = (state: { revision: number }) => state.revision;

/** Share the canvas catalogue and its revision boundary. No plugin sees queries or draft text. */
export function usePluginReferences(connection: CoreConnection | undefined) {
  const settings = useQuery({ ...settingsStateOptions(connection), select: settingsRevision });
  const revision = settings.isPlaceholderData || settings.isError ? undefined : settings.data;
  const catalogue = useQuery({ ...pluginContributionsOptions(connection, revision), select: pluginReferences });
  return catalogue.isError ? empty : catalogue.data ?? empty;
}

export function referencePanel({ panel: { plugin, id, title } }: PluginReference) {
  return canvasRequest("plugin_panel", { plugin, id, title });
}
