import type { CoreStateEnvelope } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";

import {
  settingsStateOptions,
  useCoreConnection,
} from "../app-state-query.js";
import { FileCanvas } from "./FileCanvas.js";
import type { CanvasConfig } from "./types.js";

const selectWorkspaceDirectory = (
  envelope: Extract<CoreStateEnvelope, { section: "settings" }>,
): string => envelope.state.filesystem.workspaceDirectory;

export function TodoCanvas({ config: _config, visible = true }: { config: CanvasConfig<"todo">; visible?: boolean }) {
  const connection = useCoreConnection();
  const { data: workspaceDirectory } = useQuery({
    ...settingsStateOptions(connection),
    select: selectWorkspaceDirectory,
  });

  if (!workspaceDirectory) {
    return <p className="canvas-file-state">Loading todo…</p>;
  }

  return <FileCanvas config={{ path: todoFilePath(workspaceDirectory) }} visible={visible} createIfMissing />;
}

export function todoFilePath(workspaceDirectory: string): string {
  return `${workspaceDirectory.replace(/[\\/]+$/, "")}/tasks/todo.md`;
}
