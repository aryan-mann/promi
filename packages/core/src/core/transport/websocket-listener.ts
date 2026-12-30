import { installPluginPageChannelSocket } from "../system/plugins/pages/channel-socket.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { VaultAttemptLimiter } from "../vault/http.js";
import { performanceSnapshotSchema, type PerformanceMetric } from "@promi/protocol";
import { observePerformanceEventLoop, performanceMetrics, validPerformanceTraceId } from "../lifecycle/performance.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { webSocketLink, type Link, type WebSocketLike } from "@earendil-works/chord";
import { PROMI_APP_CONTRACT_VERSION, appContractSchema, refreshRequiredSchema } from "@promi/protocol";
import {
  coreStateInvalidationSchema,
  coreStateRevisionsSchema,
} from "@promi/protocol";
import { Server as SocketIoServer } from "socket.io";
import { WebSocket, WebSocketServer } from "ws";

import { HtmlPreviewCapabilities } from "../filesystem/html-preview.js";
import { describeError, json, type HttpRoute, type HttpRouteContext } from "./http-helpers.js";
import type { WebSocketListenerOptions } from "./listener-options.js";
import { serveDesignAsset } from "./design-assets.js";
import { handleAppRoutes } from "./routes/apps.js";
import { handleAutomationRoutes } from "./routes/automations.js";
import { handleComposerActionRoutes } from "./routes/composer.js";
import { handleFileRoutes } from "./routes/files.js";
import { handleFilesystemRoutes } from "./routes/filesystem.js";
import { handleHostRoutes } from "./routes/host.js";
import { handleInteractionRoutes } from "./routes/interactions.js";
import { handleMessageRoutes } from "./routes/messages.js";
import { handleModelRoutes } from "./routes/models.js";
import { handlePluginRoutes, handlePluginStylesheetRoutes } from "./routes/plugins.js";
import { handlePreAuthRoutes } from "./routes/pre-auth.js";
import { handleProjectRoutes } from "./routes/projects.js";
import { handleReviewRoutes } from "./routes/review.js";
import { handleSessionReadRoutes, handleSessionRoutes } from "./routes/sessions.js";
import { handleSettingsRoutes } from "./routes/settings.js";
import { handleStateRoutes } from "./routes/state.js";

export type { WebSocketListenerOptions } from "./listener-options.js";

export const MAX_PENDING_BYTES = 64 * 1024 * 1024;
export const MAX_INCOMING_FRAME_BYTES = 16 * 1024 * 1024;
export const MAX_OUTGOING_FRAME_BYTES = 16 * 1024 * 1024;
const APP_SOCKET_PATH = "/app/socket.io";
const APP_SOCKET_MAX_MESSAGE_BYTES = 64 * 1024;
const APP_STATE_SYNC_INTERVAL_MS = 15_000;

/** Route groups in dispatch order; an earlier group's match always wins. */
const HTTP_ROUTES: readonly HttpRoute[] = [
  handleHostRoutes,
  handleStateRoutes,
  handleProjectRoutes,
  handleAutomationRoutes,
  handleSettingsRoutes,
  handleAppRoutes,
  handlePluginStylesheetRoutes,
  handleComposerActionRoutes,
  handlePluginRoutes,
  handleModelRoutes,
  handleFilesystemRoutes,
  handleInteractionRoutes,
  handleSessionReadRoutes,
  handleReviewRoutes,
  handleFileRoutes,
  handleMessageRoutes,
  handleSessionRoutes,
];

/** The listener owns transport lifetime, not presentation authority. */
export type ChordConnectionAcceptor = (link: Link) => { close(): Promise<void> };

/**
 * One authenticated loopback server for Chord links and app-level state.
 *
 * Authentication happens before the chat server sees a connection. The listener binds
 * only to a loopback address; it is not a remote deployment surface.
 */
function performanceHttpMetric(pathname: string): PerformanceMetric | undefined {
  switch (pathname) {
    case "/app/state/bootstrap": return "http.bootstrap";
    case "/app/state/chats": return "http.chats";
    case "/app/state/settings": return "http.settings";
    case "/app/state/models": return "http.models";
    case "/app/state/activity": return "http.activity";
    case "/app/state/automations": return "http.automations";
    default: return /^\/app\/sessions\/[^/]+\/trajectory$/.test(pathname) ? "http.trajectory" : undefined;
  }
}

export class PromiWebSocketListener {
  // Modules, frames and workers load relative URLs without the app bearer. This
  // per-listener capability only reads a fixed set of public build bytes.
  private readonly designPath = `/app/design-assets/${randomBytes(32).toString("base64url")}/`;
  private readonly performanceObserver = observePerformanceEventLoop();
  private readonly vaultAttemptLimiter = new VaultAttemptLimiter();
  private readonly clients = new Set<WebSocket>();
  private readonly connections = new Set<{ close(): Promise<void> }>();
  private readonly retiring = new Set<Promise<void>>();
  private closing: Promise<void> | undefined;
  private wsServer: WebSocketServer | undefined;
  private server: Server | undefined;
  private appSocket: SocketIoServer | undefined;
  private accept: ChordConnectionAcceptor | undefined;
  private unsubscribeState: (() => void) | undefined;
  private stateSyncTimer: NodeJS.Timeout | undefined;
  private boundAddress: string | undefined;
  private readonly htmlPreviews = new HtmlPreviewCapabilities();

  private readonly uploadSlots = { active: 0 };

  constructor(private readonly options: WebSocketListenerOptions) {}

  get address(): string | undefined {
    return this.boundAddress;
  }

  async start(accept?: ChordConnectionAcceptor): Promise<void> {
    if (this.server || this.closing) throw new Error("WebSocket listener has already started");
    this.accept = accept;
    const wsServer = new WebSocketServer({
      noServer: true, maxPayload: MAX_INCOMING_FRAME_BYTES, perMessageDeflate: false,
    });
    this.wsServer = wsServer;
    const server = createServer((request, response) => {
      void this.handleHttp(request, response).catch(() => {
        if (!response.headersSent) json(response, 500, { error: "Request failed" });
        else response.destroy();
      });
    });
    this.server = server;
    const appSocket = new SocketIoServer(server, {
      path: APP_SOCKET_PATH,
      transports: ["websocket"],
      allowUpgrades: false,
      serveClient: false,
      maxHttpBufferSize: APP_SOCKET_MAX_MESSAGE_BYTES,
      pingInterval: 15_000,
      pingTimeout: 10_000,
      perMessageDeflate: false,
      allowRequest: (request, callback) => {
        callback(null, this.allowedOrigin(request.headers.origin));
      },
    });
    this.appSocket = appSocket;
    appSocket.use((socket, next) => {
      const supplied = socket.handshake.auth["token"];
      if (typeof supplied !== "string" || !equalSecret(supplied, this.options.token)) {
        next(new Error("unauthorized"));
        return;
      }
      next();
    });
    installPluginPageChannelSocket(appSocket, socket => {
      const supplied = socket.handshake.auth["token"];
      return typeof supplied === "string" && equalSecret(supplied, this.options.token);
    }, (sessionId, token, name) => {
      if (!this.accept || this.closing || !this.options.service.resolvePluginPageChannel) throw new Error("Channel unavailable");
      return this.options.service.resolvePluginPageChannel(sessionId, token, name);
    }, (sessionId, token, name, identity, revoke) => {
      if (!this.options.service.watchPluginPageChannelAuthority) throw new Error("Channel unavailable");
      return this.options.service.watchPluginPageChannelAuthority(sessionId, token, name, identity, revoke);
    });
    appSocket.on("connection", (socket) => {
      // Clients compare this with the contract they were built for and ask for a reload.
      socket.emit("app:contract", appContractSchema.parse({ version: PROMI_APP_CONTRACT_VERSION }));
      socket.emit("app:sync", coreStateRevisionsSchema.parse(this.options.appState.revisionSnapshot()));
    });

    server.on("upgrade", (request, socket, head) => {
      const url = parseRequestUrl(request.url);
      if (url?.pathname === APP_SOCKET_PATH || url?.pathname.startsWith(`${APP_SOCKET_PATH}/`)) return;
      if (url?.pathname !== "/pi") {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      if (!this.authorized(request) || !this.allowedOrigin(request.headers.origin)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      if (!this.accept || this.closing) {
        socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wsServer.handleUpgrade(request, socket, head, (webSocket) => {
        wsServer.emit("connection", webSocket, request);
      });
    });

    wsServer.on("connection", (webSocket) => this.acceptWebSocket(webSocket));
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.options.port ?? 0, this.options.host ?? "127.0.0.1");
    });

    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener address");
    this.boundAddress = `ws://${address.address}:${address.port}/pi`;
    this.unsubscribeState = this.options.appState.subscribe((event) => {
      // Socket.IO can mark the transport unwritable after the first frame in a burst.
      // Queue the remaining sections instead of silently deferring them to the next sync.
      this.appSocket?.emit("app:invalidate", coreStateInvalidationSchema.parse(event));
    });
    this.stateSyncTimer = setInterval(() => {
      this.appSocket?.emit(
        "app:sync",
        coreStateRevisionsSchema.parse(this.options.appState.revisionSnapshot()),
      );
    }, this.options.stateSyncIntervalMs ?? APP_STATE_SYNC_INTERVAL_MS);
    this.stateSyncTimer.unref();
  }

  close(): Promise<void> {
    return this.closing ??= this.closeListener();
  }

  private async closeListener(): Promise<void> {
    this.accept = undefined;
    this.unsubscribeState?.();
    this.unsubscribeState = undefined;
    this.performanceObserver.close();
    if (this.stateSyncTimer) clearInterval(this.stateSyncTimer);
    this.stateSyncTimer = undefined;
    for (const connection of this.connections) this.retire(connection);
    // Do not await a peer's closing handshake during process shutdown.
    for (const client of this.clients) client.terminate();
    this.clients.clear();
    await Promise.all([...this.retiring]);
    const wsServer = this.wsServer;
    this.wsServer = undefined;
    if (wsServer) await new Promise<void>((resolve) => wsServer.close(() => resolve()));
    const appSocket = this.appSocket;
    this.appSocket = undefined;
    if (appSocket) {
      appSocket.disconnectSockets(true);
      await new Promise<void>((resolve) => appSocket.close(() => resolve()));
    }
    const server = this.server;
    this.server = undefined;
    this.boundAddress = undefined;
    this.htmlPreviews.clear();
    if (!server?.listening) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  httpOrigin(): string {
    if (!this.boundAddress) throw new Error("Listener has not started");
    return this.boundAddress.replace(/^ws:/, "http:").replace(/\/pi$/, "");
  }

  private acceptWebSocket(webSocket: WebSocket): void {
    const accept = this.accept;
    if (!accept) {
      webSocket.close(1011, "Server not ready");
      return;
    }
    this.clients.add(webSocket);
    webSocket.on("error", () => webSocket.terminate());
    webSocket.once("close", () => this.clients.delete(webSocket));
    const link = webSocketLink(boundedWebSocket(webSocket), {
      acceptPacked: false, compress: false, maxOutgoingFrameBytes: MAX_OUTGOING_FRAME_BYTES,
    });
    try {
      const connection = accept(link);
      this.connections.add(connection);
      link.onClose(() => this.retire(connection));
      if (link.closed) this.retire(connection);
    } catch {
      link.close("Connection unavailable");
      webSocket.terminate();
    }
  }

  private retire(connection: { close(): Promise<void> }): void {
    if (!this.connections.delete(connection)) return;
    const retirement = Promise.resolve().then(() => connection.close()).catch((error: unknown) => {
      process.stderr.write(`Could not close chat connection: ${describeError(error)}\n`);
    });
    this.retiring.add(retirement);
    void retirement.finally(() => this.retiring.delete(retirement));
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = parseRequestUrl(request.url);
    const context: HttpRouteContext = {
      request,
      response,
      url,
      options: this.options,
      htmlPreviews: this.htmlPreviews,
      designPath: this.designPath,
      vaultAttemptLimiter: this.vaultAttemptLimiter,
      uploadSlots: this.uploadSlots,
    };
    if (request.method === "GET" && request.url?.startsWith(this.designPath) && this.allowedOrigin(request.headers.origin)) {
      const root = new URL(import.meta.url.endsWith(".ts") ? "../../../dist/design/" : "./design/", import.meta.url);
      return serveDesignAsset(request.url.slice(this.designPath.length), response, root);
    }
    if (handlePreAuthRoutes(context)) return;
    const mcpAppCall = /^\/app\/sessions\/([^/]+)\/mcp-apps\/([^/]+)\/(request|view\/close)$/.exec(url?.pathname ?? "");
    const mcpAppPreflight = request.method === "OPTIONS" && mcpAppCall && request.headers["access-control-request-method"] === "POST";
    if ((!mcpAppPreflight && !this.authorized(request)) || !this.allowedOrigin(request.headers.origin)) {
      json(response, 401, { error: "unauthorized" });
      return;
    }
    const traceId = validPerformanceTraceId(request.headers["x-promi-trace"]);
    response.setHeader("X-Promi-Trace", traceId);
    const metric = request.method === "GET" ? performanceHttpMetric(url?.pathname ?? "") : undefined;
    if (metric) {
      const receivedAt = performance.now();
      response.once("finish", () => performanceMetrics.record(metric, performance.now() - receivedAt,
        response.statusCode < 400 ? "ok" : "error", traceId));
    }
    if (request.method === "GET" && url?.pathname === "/app/performance") {
      json(response, 200, performanceSnapshotSchema.parse({
        ...performanceMetrics.snapshot(), eventLoop: this.performanceObserver.snapshot(),
      }));
      return;
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, If-Match, X-Promi-Trace, X-Promi-Upload-Name",
        "Access-Control-Max-Age": "600",
        "Cache-Control": "no-store",
      });
      response.end();
      return;
    }
    // A change from a client built for another app contract could be misread; refuse it with a
    // clear reload outcome. Reads stay available. Clients from before contracts send no version.
    const contract = url?.searchParams.get("contract");
    if (request.method !== "GET" && request.method !== "HEAD" && url?.pathname.startsWith("/app/")
      && contract !== null && contract !== undefined && contract !== String(PROMI_APP_CONTRACT_VERSION)) {
      json(response, 409, refreshRequiredSchema.parse({
        error: "Promi was updated. Reload to continue.",
        code: "refresh_required",
        contract: PROMI_APP_CONTRACT_VERSION,
      }));
      return;
    }
    for (const route of HTTP_ROUTES) {
      const handled = route(context);
      if (handled === false) continue;
      if (handled !== true) await handled;
      return;
    }
    json(response, 404, { error: "not_found" });
  }

  private authorized(request: IncomingMessage): boolean {
    const url = parseRequestUrl(request.url);
    const supplied =
      url?.searchParams.get("token") ??
      request.headers.authorization?.replace(/^Bearer\s+/i, "") ??
      "";
    return equalSecret(supplied, this.options.token);
  }

  private allowedOrigin(origin: string | undefined): boolean {
    if (!origin || origin === "null" || origin === "file://") return true;
    try {
      const parsed = new URL(origin);
      return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
    } catch {
      return false;
    }
  }
}

/** Raw limits apply to every frame, independently of Chord's call/flow-control windows. */
export function boundedWebSocket(socket: WebSocketLike & {
  readonly bufferedAmount: number;
  terminate(): void;
}): WebSocketLike {
  return {
    get readyState() { return socket.readyState; },
    addEventListener: socket.addEventListener.bind(socket),
    close: (code, reason) => socket.close(code, reason),
    send(data) {
      const bytes = typeof data === "string" ? Buffer.byteLength(data, "utf8") : data.byteLength;
      if (socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount + bytes > MAX_PENDING_BYTES) {
        // Chord send is synchronous and some response continuations do not catch send
        // exceptions. End the link through its socket event, never reject an orphan promise.
        socket.terminate();
        return;
      }
      socket.send(data);
    },
  };
}

function equalSecret(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseRequestUrl(input: string | undefined): URL | undefined {
  if (!input) return undefined;
  try {
    return new URL(input, "http://127.0.0.1");
  } catch {
    return undefined;
  }
}
