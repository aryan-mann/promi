import { listDeferredWaits } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { queryOptions, skipToken } from "@tanstack/react-query";

export function deferredWaitsKey(connection: CoreConnection) {
  return ["deferred-waits", connection.serverId, connection.httpOrigin] as const;
}

export function deferredWaitsOptions(connection: CoreConnection | undefined, sessionId: string) {
  return queryOptions({
    queryKey: connection
      ? [...deferredWaitsKey(connection), sessionId] as const
      : ["deferred-waits", "pending", sessionId] as const,
    queryFn: connection ? () => listDeferredWaits(connection, sessionId) : skipToken,
  });
}
