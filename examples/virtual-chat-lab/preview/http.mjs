// Independent demo surface: no Promi server, profile, auth material, plugins or tool routes.
import { attachPane } from "../pane-socket.mjs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, join, extname } from "node:path";
const { WebSocketServer } = createRequire(new URL("../../../packages/core/package.json", import.meta.url))("ws");
const folder = resolve(import.meta.dirname, "../../../apps/desktop/out/preview");
const types = {
  ".js": "text/javascript",
  ".png": "image/png",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".html": "text/html",
};
const assets = new Map();
for (const item of [
  "index.html",
  ...readdirSync(join(folder, "assets"))
    .filter((x) => types[extname(x)])
    .map((x) => "assets/" + x),
]) {
  assets.set(item === "index.html" ? "/" : "/" + item, [types[extname(item)], readFileSync(join(folder, item))]);
}
export function createDemo({ owner, origin, lab }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 50000, perMessageDeflate: false });
  const allowed = (req) =>
    owner &&
    req.headers["tailscale-user-login"] === owner &&
    req.headers.host === new URL(origin()).host &&
    (!req.headers.origin || req.headers.origin === origin()) &&
    ((req.url === "/" && req.method === "GET" && req.headers["sec-fetch-mode"] === "navigate") ||
      !req.headers["sec-fetch-site"] ||
      ["none", "same-origin"].includes(req.headers["sec-fetch-site"]));
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self' " +
        origin().replace(/^http/, "ws") +
        "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    res.setHeader("Referrer-Policy", "no-referrer");
    if (!allowed(req)) return res.writeHead(403).end();
    if (req.url === "/lab/links" && ["GET", "POST"].includes(req.method)) {
      try {
        let body = null;
        if (req.method === "POST") {
          if (req.headers.origin !== origin() || req.headers["content-type"] !== "application/json")
            return res.writeHead(403).end();
          let data = "";
          req.setEncoding("utf8");
          for await (const part of req) {
            data += part;
            if (data.length > 4096) return res.writeHead(413).end();
          }
          body = JSON.parse(data);
        }
        const catalog = lab.catalog(req.method, body);
        if (!catalog) return res.writeHead(400).end();
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(catalog));
      } catch {
        return res.writeHead(400).end();
      }
    }
    const file = assets.get(req.url);
    if (!file || !["GET", "HEAD"].includes(req.method)) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": file[0] });
    res.end(file[1]);
  });
  server.on("upgrade", (req, socket, head) => {
    const match = /^\/lab\/terminal\/v%3A(codex|[0-9a-f-]{36})$/.exec(req.url);
    if (!allowed(req) || req.headers.origin !== origin() || !match || wss.clients.size >= 6)
      return socket.destroy();
    attachPane(wss, lab, "v:" + match[1], req, socket, head);
  });
  return {
    server,
    close() {
      for (const c of wss.clients) c.terminate();
      wss.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
