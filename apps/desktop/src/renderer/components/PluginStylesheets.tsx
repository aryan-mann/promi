import { useQueries, useQuery } from "@tanstack/react-query";

import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { pluginStylesheetEntryOptions, pluginStylesheetsOptions, usePluginStylesOff } from "../plugin-styles.js";

/**
 * App-wide stylesheets of enabled plugins, rendered after Promi's own styles (which load in the
 * document head) in plugin-id order. They follow plugin state without a page refresh: a new
 * generation replaces a plugin's CSS, and disabling or removing the plugin drops it. Turning plugin
 * styles off in Settings, or `?noPluginStyles=1`, renders none.
 */
export function PluginStylesheets() {
  const connection = useCoreConnection();
  const off = usePluginStylesOff();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  const stylesheets = useQuery({ ...pluginStylesheetsOptions(connection, settingsRevision), enabled: !off }).data ?? [];
  const entries = useQueries({
    queries: (off ? [] : stylesheets).map((stylesheet) => pluginStylesheetEntryOptions(connection, stylesheet)),
  });
  if (off) return null;
  return (
    <>
      {stylesheets.map((stylesheet, index) => {
        const css = entries[index]?.data?.css;
        return css === undefined ? null : (
          // Text content, never parsed as HTML, so the CSS cannot add markup.
          <style key={`${stylesheet.plugin}:${stylesheet.generation}`} data-promi-plugin-style={stylesheet.plugin}>
            {css}
          </style>
        );
      })}
    </>
  );
}
