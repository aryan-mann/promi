import { listComputerProviders, listComputerSessions, listComputerTargets } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { queryOptions, skipToken } from "@tanstack/react-query";

export function computerProvidersOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: ["computers", connection?.serverId ?? "pending", "providers"],
    queryFn: connection ? ({ signal }) => listComputerProviders(connection, signal) : skipToken,
    // Providers may change on explicit plugin reconciliation, not only on page mount.
    refetchInterval: 5000,
  });
}
export function computerTargetsOptions(connection: CoreConnection | undefined, chatId: string, plugin: string, provider: string) {
  return queryOptions({
    queryKey: ["computers", connection?.serverId ?? "pending", chatId, plugin, provider, "targets"],
    queryFn: connection ? ({ signal }) => listComputerTargets(connection, chatId, plugin, provider, signal) : skipToken,
  });
}
export function computerSessionsOptions(connection: CoreConnection | undefined, chatId: string) {
  return queryOptions({
    queryKey: ["computers", connection?.serverId ?? "pending", chatId, "sessions"],
    queryFn: connection ? ({ signal }) => listComputerSessions(connection, chatId, signal) : skipToken,
    refetchInterval: 2000,
  });
}
