import { listSessionFiles, readSessionFile } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { queryOptions, skipToken } from "@tanstack/react-query";

export function fileListOptions(
  connection: CoreConnection | undefined,
  sessionId: string,
  path?: string,
) {
  return queryOptions({
    queryKey: [
      "core",
      connection?.serverId ?? "pending",
      connection?.httpOrigin ?? "pending",
      "session",
      sessionId,
      "canvas-files",
      "list",
      path ?? null,
    ] as const,
    queryFn: connection
      ? ({ signal }) => listSessionFiles(connection, sessionId, path, signal)
      : skipToken,
  });
}

export function fileContentOptions(
  connection: CoreConnection | undefined,
  sessionId: string,
  path: string,
) {
  return queryOptions({
    queryKey: [
      "core",
      connection?.serverId ?? "pending",
      connection?.httpOrigin ?? "pending",
      "session",
      sessionId,
      "canvas-files",
      "content",
      path,
    ] as const,
    queryFn: connection
      ? ({ signal }) => readSessionFile(connection, sessionId, path, signal)
      : skipToken,
  });
}

export function sessionFilesKey(connection: CoreConnection, sessionId: string) {
  return [
    "core",
    connection.serverId,
    connection.httpOrigin,
    "session",
    sessionId,
    "canvas-files",
  ] as const;
}
