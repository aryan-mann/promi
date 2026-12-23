import { useQuery } from "@tanstack/react-query";
import { PanelsTopLeft } from "lucide-react";

import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { requestCanvasTab } from "../canvas/pending-canvas-requests.js";
import { pluginContributionsOptions } from "../canvas/plugin-contributions.js";
import { Button } from "./ui/button.js";

/**
 * Sidebar entries of enabled plugins (plugin host API 2). Each opens the plugin's page in Main Chat's
 * canvas, bound to one file in Main Chat's folder, so it has exactly Main Chat's file access.
 */
export function PluginSidebarEntries({
  mainChatId,
  disabled,
  onOpenMainChat,
}: {
  mainChatId: string | undefined;
  disabled: boolean;
  onOpenMainChat(): void;
}) {
  const connection = useCoreConnection();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  const contributions = useQuery(pluginContributionsOptions(connection, settingsRevision)).data ?? [];
  const entries = contributions.filter((contribution) => contribution.kind === "sidebarEntry");
  if (!mainChatId || entries.length === 0) return null;
  return (
    <nav className="plugin-sidebar-entries" aria-label="Plugin pages">
      {entries.map((entry) => (
        <Button
          unstyled
          key={`${entry.plugin}/${entry.id}`}
          type="button"
          className="plugin-sidebar-entry"
          disabled={disabled}
          title={`From the ${entry.plugin} plugin; opens in Main Chat`}
          onClick={() => {
            requestCanvasTab(mainChatId, {
              kind: "plugin_panel",
              config: { plugin: entry.plugin, id: entry.id, title: entry.title },
            });
            onOpenMainChat();
          }}
        >
          <PanelsTopLeft aria-hidden="true" className="size-4" />
          <span>{entry.title}</span>
        </Button>
      ))}
    </nav>
  );
}
