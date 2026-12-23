import { resolvePluginPanelFile } from "@promi/client";
import type { CanvasTextFileContent, CoreConnection } from "@promi/protocol";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { Button } from "../components/ui/button.js";
import { useCanvas } from "./actions.js";
import { fileContentOptions } from "./file-queries.js";
import { pluginContributionsOptions } from "./plugin-contributions.js";
import type { AbsentFile } from "./plugin-file-viewer-bridge.js";
import { PluginViewSection, ViewerFrame } from "./PluginFileViewer.js";
import type { CanvasConfig } from "./types.js";

/**
 * A plugin's thread panel: its page, bound to one file in the current chat's folder (for example the
 * task board's `task-board.json`). It uses the same isolated frame and bridge as file viewers.
 */
export function PluginPanelCanvas({ config }: { config: CanvasConfig<"plugin_panel"> }) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const queryClient = useQueryClient();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  const contributions = useQuery(pluginContributionsOptions(connection, settingsRevision));
  const contribution = contributions.data?.find((candidate) =>
    (candidate.kind === "threadPanel" || candidate.kind === "sidebarEntry") &&
    candidate.plugin === config.plugin && candidate.id === config.id);
  const panelKey = panelFileKey(connection, sessionId, config.plugin, config.id, contribution?.generation);
  const panelFile = useQuery({
    queryKey: panelKey,
    queryFn: connection && contribution
      ? ({ signal }) => resolvePluginPanelFile(connection, sessionId, config.plugin, config.id, signal)
      : skipToken,
  });
  const path = panelFile.data?.path;
  const contentOptions = fileContentOptions(connection, sessionId, path ?? "");
  const file = useQuery({ ...contentOptions, enabled: Boolean(path && panelFile.data?.exists) });
  const name = path ? path.split(/[\\/]/).at(-1) ?? path : config.title;

  const current: CanvasTextFileContent | AbsentFile | undefined = !panelFile.data
    ? undefined
    : !panelFile.data.exists
      ? { absent: true, path: panelFile.data.path, name }
      : file.data?.kind === "text" ? file.data : undefined;


  if (contributions.data && !contribution) {
    return (
      <section className="canvas-file">
        <p className="canvas-file-state">{config.title} is not available: its plugin is off, removed or no longer offers this panel.</p>
      </section>
    );
  }
  if (!contribution) return <section className="canvas-file"><p className="canvas-file-state">Loading…</p></section>;
  // A panel's binding is part of page identity. Do not acquire a grant for an unresolved path
  // only to replace it when the file query finishes.
  if (!path) return <section className="canvas-file"><p className={panelFile.error ? "canvas-file-state error" : "canvas-file-state"}>
    {panelFile.error instanceof Error ? panelFile.error.message : panelFile.error ? "Could not open the panel" : "Loading…"}
  </p></section>;

  const refresh = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Refresh panel"
      title="Refresh panel"
      disabled={!connection || panelFile.isFetching || file.isFetching}
      onClick={() => {
        void queryClient.invalidateQueries({ queryKey: panelKey });
        if (path) void queryClient.invalidateQueries({ queryKey: contentOptions.queryKey });
      }}
    >
      <RefreshCw className={panelFile.isFetching || file.isFetching ? "spin" : undefined} />
    </Button>
  );

  return (
    <div className="canvas-file-frame">
      <PluginViewSection contribution={contribution} name={config.title} path={path} headerAction={refresh}>
        {(view) => (
          <ViewerFrame
            key={view.page.accessToken}
            view={view}
            path={path}
            file={current}
            title={`${contribution.title} panel`}
          />
        )}
      </PluginViewSection>
    </div>
  );
}

function panelFileKey(
  connection: CoreConnection | undefined,
  sessionId: string,
  plugin: string,
  id: string,
  generation: string | undefined,
) {
  return [
    "core",
    connection?.serverId ?? "pending",
    connection?.httpOrigin ?? "pending",
    "session",
    sessionId,
    "plugin-panel-file",
    plugin,
    id,
    generation ?? null,
  ] as const;
}
