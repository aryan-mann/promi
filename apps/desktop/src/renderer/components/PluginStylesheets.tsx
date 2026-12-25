import type { PluginStylesheet } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";

import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { workspaceTheme } from "../workspace-theme.js";
import { selectedStylesheet, pluginStylesheetEntryOptions, pluginStylesheetsOptions, usePluginStylesOff } from "../plugin-styles.js";

/** Fetch only the chosen stylesheet. Switching themes, removal or recovery immediately unmounts it. */
export function PluginStylesheets() {
  const connection = useCoreConnection();
  const off = usePluginStylesOff();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  const available = useQuery({ ...pluginStylesheetsOptions(connection, settingsRevision), enabled: !off }).data ?? [];
  const selected = selectedStylesheet(available, workspaceTheme.use());
  return !off && selected ? <ThemeStyle key={selected.plugin + ":" + selected.generation} stylesheet={selected} /> : null;
}

function ThemeStyle({ stylesheet }: { stylesheet: PluginStylesheet }) {
  const connection = useCoreConnection();
  const { data } = useQuery(pluginStylesheetEntryOptions(connection, stylesheet));
  // Text content only, so a plugin cannot inject markup.
  return data ? <style data-promi-plugin-style={stylesheet.plugin}>{data.css}</style> : null;
}
