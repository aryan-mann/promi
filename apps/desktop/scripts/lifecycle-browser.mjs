import { isAppPagePath } from "./app-routes.mjs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { pipeline } from "node:stream";
import { guardPrivateCredentials } from "./private-credentials-wire.mjs";
import { guardComputerRequests } from "./computer-wire.mjs";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { generationMatches } from "./lifecycle-wire.mjs";
import { prepareSchema, confirmSchema, cancelSchema, interruptSchema, statusSchema, supervisorStatusSchema, supervisorDiagnosticsSchema, prepareResultSchema } from "./lifecycle-wire.mjs";

const PREFIX = "/__promi/lifecycle";
const SUPERVISOR = "/__supervisor";
const API = `${SUPERVISOR}/api`;
const ASSETS = "/__promi/assets/";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".wasm": "application/wasm" };
const inside = (root, path) => { const part = relative(root, path); return part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part); };
const canonicalRequest = (request, origin) => {
  if (request.headers.host !== new URL(origin).host || !request.url?.startsWith("/") || request.url.startsWith("//")) return false;
  const parsed = new URL(request.url, origin);
  return parsed.origin === origin && `${parsed.pathname}${parsed.search}` === request.url;
};
export function json(response, status, value) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) { response.destroy(); return; }
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(value));
}
export function unsupportedLifecycle(reason) {
  return { supported: false, reason, generation: null, rollbackAvailable: false, job: null };
}
export function unsupportedSupervisor(reason) {
  return { ...unsupportedLifecycle(reason), applicationState: "stopped", availableActions: [], recoveryRequired: false };
}
async function body(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) throw new Error("Lifecycle body exceeds limit");
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected JSON object");
  return value;
}

/** Invoke only after the existing Tailnet/password gates. No CORS headers, no commands/paths. */
export async function lifecycleRequest(request, response, { supervisor, origin, authorized, reason }) {
  const [path, query] = (request.url ?? "").split("?");
  const legacy = path === PREFIX || path?.startsWith(`${PREFIX}/`);
  if (!legacy && path !== API && !path?.startsWith(`${API}/`)) return false;
  const route = path.slice(legacy ? PREFIX.length : API.length);
  if (!authorized(request)) { json(response, 401, { error: "password_required" }); return true; }
  if ((request.headers.origin && request.headers.origin !== origin()) || request.headers["sec-fetch-site"] === "cross-site") { json(response, 403, { error: "same_origin_required" }); return true; }
  // Slot builds may carry the strict pre-diagnostics Settings parser. Make
  // extensions opt-in so returning to an old build leaves its client usable.
  const detailed = new URLSearchParams(query).get("details") === "1";
  const status = () => legacy ? statusSchema.parse(supervisor ? supervisor.status() : unsupportedLifecycle(reason))
    : supervisorStatusSchema.parse(supervisor ? supervisor.inspect({ detailed }) : unsupportedSupervisor(reason));
  if (request.method === "GET" && route === (legacy ? "" : "/status")) {
    json(response, 200, status());
    return true;
  }
  if (!legacy && request.method === "GET" && route === "/diagnostics") {
    if (!supervisor) json(response, 409, { error: "lifecycle_unsupported" });
    else json(response, 200, supervisorDiagnosticsSchema.parse(supervisor.diagnostics()));
    return true;
  }
  if (!supervisor) { json(response, 409, { error: "lifecycle_unsupported" }); return true; }
  if (request.method !== "POST" || request.headers.origin !== origin() || request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") { json(response, 403, { error: "same_origin_json_required" }); return true; }
  try {
    const input = await body(request);
    if (route === "/prepare") {
      json(response, 200, prepareResultSchema.parse(supervisor.prepare(prepareSchema.parse(input))));
    } else if (route === "/confirm") {
      supervisor.confirm(confirmSchema.parse(input));
      json(response, 200, status());
    } else if (route === "/cancel") {
      supervisor.cancel(cancelSchema.parse(input));
      json(response, 200, status());
    } else if (!legacy && route === "/interrupt") {
      supervisor.interrupt(interruptSchema.parse(input));
      json(response, 200, status());
    } else json(response, 404, { error: "not_found" });
  } catch {
    json(response, 409, { error: "lifecycle_request_rejected", message: "State changed, confirmation expired, or request was invalid. Read status before trying again." });
  }
  return true;
}

export function pageForGeneration(html, generation) {
  if (!/^[a-zA-Z0-9-]{1,256}$/.test(generation)) throw new Error("Invalid asset generation");
  const base = `${ASSETS}${generation}/`;
  return html.replace("<head>", `<head><meta name="promi-generation" content="${generation}">`)
    .replace(/\b(src|href)=(['"])(?![a-z]+:|\/\/|#)([^'"]+)\2/gi, (_all, attribute, quote, path) => `${attribute}=${quote}${base}${path.replace(/^\.?\//, "")}${quote}`);
}

/** Host-owned page: available before a renderer generation has been built. */
export function applicationWaitingPage(status) {
  const phase = status?.job?.phase;
  const failed = phase === "failed" || phase === "cancelled";
  const title = failed ? "Promi couldn’t start" : "Getting Promi ready";
  const details = {
    building: "Preparing your application. The first build can take a few minutes.",
    draining: "Waiting for current work to finish.",
    cancelling: "Cancelling startup and cleaning up the prepared update.",
    stopping: "Restarting your application.",
    starting: "Starting your application.",
    publishing: "Finishing up. Your workspace will open shortly.",
    cancelled: "Startup was cancelled. Check the terminal before trying again.",
  };
  const message = failed && (status.job.summary ?? status.job.error)
    ? (status.job.summary ?? status.job.error)
    : details[phase] ?? "Your workspace will open automatically.";
  const escape = (text) => text.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${failed ? "" : '<meta http-equiv="refresh" content="2">'}
<title>${title} · Promi</title>
<style>
:root { color-scheme: dark; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #e4e7eb; background: #0e1116; -webkit-font-smoothing: antialiased; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: linear-gradient(#0e111626, #0e111659), url('/__supervisor/assets/login-background.webp') center / cover; }
main { width: min(100%, 420px); padding: 40px 32px; text-align: center; border: 1px solid #ffffff24; border-radius: 28px; background: #161b22c7; -webkit-backdrop-filter: blur(18px) saturate(1.12); backdrop-filter: blur(18px) saturate(1.12); box-shadow: 0 24px 64px #0005, inset 0 1px 0 #ffffff0d; }
.brand { font-size: 52px; line-height: 1.1; font-weight: 600; letter-spacing: -.055em; margin-bottom: 32px; }
h1 { font-size: 19px; font-weight: 550; letter-spacing: -.4px; margin: 22px 0 10px; text-wrap: balance; }
p { font-size: 14px; line-height: 1.6; color: #a0a8b5; overflow-wrap: anywhere; margin: 0; text-wrap: pretty; }
.hint { margin-top: 26px; }
a { display: inline-block; padding: 8px 12px; font-size: 12px; color: #a0a8b5; text-underline-offset: 4px; transition: color 160ms; }
a:hover { color: #fff; }
/* A failed start is never a dead end: the way to fix it is the main thing on the card. */
a.fix { display: block; padding: 13px 18px; border-radius: 14px; background: #f0803c; color: #1a0e06; font-size: 15px; font-weight: 600; text-decoration: none; transition: filter 160ms; }
a.fix:hover { color: #1a0e06; filter: brightness(1.07); }
.spinner { width: 26px; height: 26px; margin: 0 auto; border: 2px solid #ffffff14; border-top-color: #f0803c; border-radius: 50%; animation: spin 900ms linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } a { transition: none; } }
</style></head><body><main><div class="brand">Promi</div>
${failed ? "" : '<div class="spinner" aria-hidden="true"></div>'}
<h1>${title}</h1><p role="status">${escape(message)}</p>
${failed ? '<p class="hint"><a class="fix" href="/__supervisor">See what went wrong and fix it</a></p>' : '<p class="hint"><a href="/__supervisor">Open recovery</a></p>'}
</main></body></html>`;
}

/** Stable production endpoint. Security policy is injected from the existing browser launcher. */
export function createProductionBrowser({ supervisor, fixedGeneration, getConnection, rendererOutput, origin, tls, authorize, passwordMiddleware, passwordAuthorized, guardWebSocket, debugMiddleware = (_request, _response, next) => next(), unsupportedReason, pwaIdentity, hostRequest, trustedProxyOrigin }) {
  // Capture the host UI at launch so checkout edits cannot partially update it.
  const recoveryAssets = new Map([
    [SUPERVISOR, readFile(new URL("./supervisor-page.html", import.meta.url)).catch(() => null)],
    [`${SUPERVISOR}/assets/page.js`, readFile(new URL("./supervisor-page.js", import.meta.url)).catch(() => null)],
    [`${SUPERVISOR}/assets/login-background.webp`, readFile(new URL("../src/renderer/public/assets/login-background.webp", import.meta.url))
      .catch(() => readFile(resolve(rendererOutput, "assets/login-background.webp"))).catch(() => null)],
  ]);
  const sockets = new Set();
  const upgraded = new Set();
  let closing;
  const trackSocket = (socket) => {
    if (sockets.has(socket)) return;
    sockets.add(socket);
    // Own errors before authentication, rejection writes, or upstream attachment.
    socket.on("error", () => socket.destroy());
    socket.once("close", () => { sockets.delete(socket); upgraded.delete(socket); });
  };
  const fallbackGeneration = fixedGeneration ?? "unmanaged";
  const generation = () => supervisor?.active()?.id ?? fallbackGeneration;
  const connection = () => supervisor ? supervisor.connection() : getConnection();
  const retained = () => supervisor ? supervisor.retained() : [{ id: fallbackGeneration, rendererOutput }];
  const available = () => Boolean(connection());
  const lifecycle = { supervisor, origin, authorized: passwordAuthorized, reason: unsupportedReason };

  async function handle(request, response) {
    const url = new URL(request.url ?? "/", origin());
    if (hostRequest && await hostRequest(request, response)) return;
    if (await lifecycleRequest(request, response, lifecycle)) return;
    if (pwaIdentity && await pwaIdentity.request(request, response)) return;
    const path = url.pathname;
    // This page and its script belong to the stable host, never an application slot.
    if (path === `${SUPERVISOR}/assets/login-background.webp`) {
      if (!["GET", "HEAD"].includes(request.method)) { json(response, 405, { error: "method_not_allowed" }); return; }
      const contents = await recoveryAssets.get(path);
      if (!contents) { json(response, 404, { error: "background_unavailable" }); return; }
      response.writeHead(200, { "Content-Type": "image/webp", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(request.method === "HEAD" ? undefined : contents);
      return;
    }
    if (path === SUPERVISOR || path === `${SUPERVISOR}/` || path === `${SUPERVISOR}/assets/page.js`) {
      if (!["GET", "HEAD"].includes(request.method)) { json(response, 405, { error: "method_not_allowed" }); return; }
      const script = path.endsWith("/assets/page.js");
      const contents = await recoveryAssets.get(script ? path : SUPERVISOR);
      if (!contents) { json(response, 503, { error: "supervisor_asset_unavailable" }); return; }
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(200, { "Content-Type": script ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      });
      response.end(request.method === "HEAD" ? undefined : contents);
      return;
    }
    if (path.startsWith(`${SUPERVISOR}/`)) { json(response, 404, { error: "not_found" }); return; }
    if (path === "/__promi/connection" && request.method === "GET") {
      const core = connection();
      if (!core) { json(response, 503, { error: "core_unavailable" }); return; }
      const publicOrigin = origin();
      json(response, 200, { httpOrigin: publicOrigin, webSocketUrl: `${publicOrigin.replace(/^http/, "ws")}/pi`, token: core.token, serverId: core.serverId, ...(supervisor || fixedGeneration ? { generation: generation() } : {}) });
      return;
    }
    if (/^\/app\/lifecycle(?:\/|$)/.test(path)) { json(response, 403, { error: "host_only" }); return; }
    if (/^\/(?:app|pi|health)(?:\/|$)/.test(path)) {
      const core = connection();
      if (!core) { json(response, 503, { error: "core_unavailable" }); return; }
      if ((supervisor || fixedGeneration) && !["GET", "HEAD"].includes(request.method) && !generationMatches(request.headers["x-promi-generation"], generation())) {
        json(response, 409, { error: "refresh_required", message: "This page belongs to an older build. Save drafts and refresh before making changes." });
        return;
      }
      proxy(request, response, core.httpOrigin);
      return;
    }
    if (path === "/callback") { proxy(request, response, "http://127.0.0.1:19876"); return; }
    if (request.method !== "GET" && request.method !== "HEAD") { json(response, 405, { error: "method_not_allowed" }); return; }
    if (path.startsWith("/__promi/" ) && !path.startsWith(ASSETS)) { json(response, 404, { error: "not_found" }); return; }
    if (path.startsWith("/assets/")) { json(response, 410, { error: "generation_required" }); return; }
    // Only page routes get HTML. API and generation assets retain their wire contracts.
    const page = path === "/index.html" || isAppPagePath(path);
    if (page && !available()) {
      const status = supervisor?.status();
      const retrying = !["failed", "cancelled"].includes(status?.job?.phase);
      response.writeHead(503, {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        ...(retrying ? { "Retry-After": "2" } : {}),
      });
      response.end(request.method === "HEAD" ? undefined : applicationWaitingPage(status));
      return;
    }
    let descriptor;
    let asset;
    let versioned = false;
    if (path.startsWith(ASSETS)) {
      versioned = true;
      const parts = path.slice(ASSETS.length).split("/");
      const assetGeneration = parts.shift();
      descriptor = retained().find((value) => value.id === assetGeneration);
      asset = parts.join("/");
      if (!descriptor) { json(response, 410, { error: "generation_retired" }); return; }
    } else {
      descriptor = supervisor ? supervisor.active() : retained()[0];
      asset = path.slice(1);
    }
    if (!descriptor) { json(response, 503, { error: "application_starting" }); return; }
    // SPA fallback is limited to known page routes, never a missing generation asset.
    if (page) asset = "index.html";
    try {
      const root = await realpath(descriptor.rendererOutput);
      const file = await realpath(resolve(root, decodeURIComponent(asset)));
      if (!inside(root, file) || !(await stat(file)).isFile()) { json(response, 404, { error: "not_found" }); return; }
      if ((await stat(file)).size > 32 * 1024 * 1024) { json(response, 413, { error: "asset_too_large" }); return; }
      let contents = await readFile(file);
      // Standby may have been retired while this read was pending. Never serve new bytes
      // from its reused slot under the old generation URL.
      if (!retained().some((value) => value.id === descriptor.id)) { json(response, 410, { error: "generation_retired" }); return; }
      if (page) {
        let html = pageForGeneration(contents.toString("utf8"), descriptor.id);
        if (fixedGeneration && trustedProxyOrigin) {
          // The file-based desktop build permits loopback for its local client.
          // The remote page only needs its own HTTPS and WSS origins.
          const ws = new URL(trustedProxyOrigin);
          ws.protocol = "wss:";
          html = html.replace(/connect-src [^";]+/, "connect-src 'self' " + ws.origin)
            .replace(/frame-src [^";]+/, "frame-src 'self'");
        }
        contents = Buffer.from(pwaIdentity ? await pwaIdentity.page(html) : html);
      }
      if (extname(file) === ".webmanifest") {
        let manifest = JSON.parse(contents.toString("utf8"));
        if (pwaIdentity) manifest = await pwaIdentity.manifest(manifest);
        else {
          manifest.id = "/";
          manifest.scope = "/";
          manifest.start_url = "/";
          manifest.icons = (manifest.icons ?? []).map((icon) => ({ ...icon, src: `${ASSETS}${descriptor.id}/${icon.src.replace(/^\.?\//, "")}` }));
        }
        contents = Buffer.from(JSON.stringify(manifest));
      }
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(request.method === "HEAD" ? undefined : contents);
    } catch { json(response, versioned ? 410 : 404, { error: versioned ? "generation_asset_unavailable" : "not_found" }); }
  }
  const listener = (request, response) => {
    trackSocket(request.socket); // HTTPS requests expose the TLS socket, not the raw connection.
    request.on("error", () => response.destroy());
    response.on("error", () => response.destroy());
    if (!canonicalRequest(request, origin())) { json(response, 403, { error: "invalid_host_or_path" }); return; }
    void authorize(request).then((allowed) => {
      if (!allowed) { json(response, 401, { error: "tailscale_identity_required" }); return; }
      // Proxy transport trust is host configuration, never a forwarded request header.
      if (guardPrivateCredentials(request, response, origin(), trustedProxyOrigin) || guardComputerRequests(request, response, origin(), trustedProxyOrigin)) return;
      passwordMiddleware(request, response, () => {
        debugMiddleware(request, response, () => {
          void handle(request, response).catch(() => { if (!response.headersSent) json(response, 503, { error: "host_unavailable" }); else response.destroy(); });
        });
      });
    }).catch(() => { json(response, 503, { error: "tailscale_identity_unavailable" }); });
  };
  const server = tls ? createHttpsServer(tls, listener) : createHttpServer(listener);
  server.on("connection", trackSocket);
  server.on("upgrade", (request, socket, head) => {
    trackSocket(socket);
    request.on("error", () => socket.destroy());
    const reject = (status) => { if (!socket.destroyed && !socket.writableEnded) socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); };
    if (!canonicalRequest(request, origin())) { reject("403 Forbidden"); return; }
    void authorize(request).then((allowed) => {
      if (socket.destroyed) return;
      if (!allowed || !passwordAuthorized(request)) { reject("401 Unauthorized"); return; }
      const url = new URL(request.url ?? "/", origin());
      if (!/^\/(?:pi|app\/socket\.io)(?:\/|$)/.test(url.pathname)) { reject("404 Not Found"); return; }
      if (request.headers.origin !== origin()) { reject("403 Forbidden"); return; }
      if ((supervisor || fixedGeneration) && !generationMatches(url.searchParams.get("promiGeneration"), generation())) { reject("409 Conflict"); return; }
      const core = connection();
      if (!core) { reject("503 Service Unavailable"); return; }
      const target = proxyTarget(request.url, core.httpOrigin);
      const upstream = httpRequest(target, { headers: proxyHeaders(request, core.httpOrigin), method: "GET" });
      upstream.once("upgrade", (response, remote, remoteHead) => {
        const disconnect = () => { socket.destroy(); remote.destroy(); };
        remote.on("error", disconnect);
        socket.once("close", () => remote.destroy());
        remote.once("close", () => socket.destroy());
        // An upgrade begun before replacement cannot attach a stale page afterward.
        if (socket.destroyed || connection() !== core) { disconnect(); return; }
        guardWebSocket?.(request, socket, disconnect);
        if (socket.destroyed) return;
        socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(response.headers).map(([name, value]) => `${name}: ${value}`).join("\r\n")}\r\n\r\n`);
        if (remoteHead.length) socket.write(remoteHead);
        if (head.length) remote.write(head);
        upgraded.add(socket);
        remote.pipe(socket).pipe(remote);
      });
      upstream.once("response", () => { reject("502 Bad Gateway"); upstream.destroy(); });
      upstream.once("error", () => socket.destroy());
      socket.once("close", () => upstream.destroy());
      upstream.end();
    }).catch(() => reject("503 Service Unavailable"));
  });
  return {
    listen({ host, port }) { return new Promise((done, fail) => { server.once("error", fail); server.listen({ host, port, exclusive: true }, () => { server.off("error", fail); done(server.address().port); }); }); },
    closeConnections() { for (const socket of upgraded) socket.destroy(); },
    disconnectAll() { for (const socket of sockets) socket.destroy(); },
    close() { return closing ??= new Promise((done) => { server.close(done); for (const socket of sockets) socket.destroy(); }); },
  };
}
function proxyHeaders(request, origin) {
  const headers = { ...request.headers, host: new URL(origin).host, origin };
  delete headers["x-promi-lifecycle-key"];
  delete headers.cookie;
  return headers;
}
function proxyTarget(path, origin) {
  const parsed = new URL(path, "http://127.0.0.1");
  const target = new URL(origin);
  target.pathname = parsed.pathname;
  target.search = parsed.search;
  return target;
}
function proxy(request, response, origin) {
  const target = proxyTarget(request.url, origin);
  const upstream = httpRequest(target, { method: request.method, headers: proxyHeaders(request, origin) }, (incoming) => {
    if (response.destroyed) { incoming.destroy(); return; }
    response.writeHead(incoming.statusCode ?? 502, incoming.headers);
    // A reset/aborted core response must terminate this request, never the host.
    pipeline(incoming, response, () => upstream.destroy());
  });
  upstream.once("error", () => { if (!response.headersSent) json(response, 503, { error: "core_unavailable" }); else response.destroy(); });
  request.once("aborted", () => upstream.destroy());
  request.once("error", () => upstream.destroy());
  response.once("close", () => upstream.destroy());
  request.pipe(upstream); // Never replay a mutation or retry a failed upstream request.
}
