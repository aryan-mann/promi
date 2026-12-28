import { listChatSubscriptions } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { queryOptions, skipToken } from "@tanstack/react-query";

export function subscriptionsKey(connection: CoreConnection) {
  return ["chat-subscriptions", connection.serverId, connection.httpOrigin] as const;
}

export function subscriptionsOptions(connection: CoreConnection | undefined, sessionId: string) {
  return queryOptions({
    queryKey: connection ? [...subscriptionsKey(connection), sessionId] : ["chat-subscriptions", "pending", sessionId],
    queryFn: connection ? ({ signal }) => listChatSubscriptions(connection, sessionId, signal) : skipToken,
    refetchOnMount: "always",
    retry: false,
  });
}
