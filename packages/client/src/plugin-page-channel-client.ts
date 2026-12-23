import { io } from "socket.io-client";
import { PLUGIN_PAGE_CHANNEL_NAMESPACE, PLUGIN_PAGE_CHANNEL_TIMEOUT_MS, type CoreConnection } from "@promi/protocol";
import { pageGeneration } from "./generation.js";

/** A separate engine connection so plugin payloads never share the revision/invalidation queue. */
export function createPluginPageChannelConnection(connection: CoreConnection) {
  const generation = pageGeneration();
  return io(new URL(PLUGIN_PAGE_CHANNEL_NAMESPACE, connection.httpOrigin).toString(), {
    path: "/app/socket.io", transports: ["websocket"], forceNew: true,
    auth: { token: connection.token }, ...(generation ? { query: { promiGeneration: generation } } : {}),
    autoConnect: false, reconnection: false, timeout: PLUGIN_PAGE_CHANNEL_TIMEOUT_MS,
  });
}
