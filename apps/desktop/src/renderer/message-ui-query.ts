import { fetchMessageUiRegistry } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { queryOptions, skipToken } from "@tanstack/react-query";

export function messageUiRegistryOptions(connection: CoreConnection | undefined, settingsRevision: number | undefined) {
  return queryOptions({
    queryKey: ["message-ui", connection?.serverId ?? "pending", connection?.httpOrigin ?? "pending", settingsRevision ?? null] as const,
    queryFn: connection && settingsRevision !== undefined ? ({ signal }) => fetchMessageUiRegistry(connection, signal) : skipToken,
    placeholderData: undefined,
  });
}
