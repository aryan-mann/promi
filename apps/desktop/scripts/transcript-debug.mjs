import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AppRoute } from "./app-routes.mjs";

/** The local launcher supplies the bearer; the debug document never receives it. */
export function createTranscriptDebugMiddleware({ enabled, getConnection, getOrigin }) {
  return (request, response, next) => {
    if (request.url?.split("?")[0] !== AppRoute.Debug) return next();
    const fail = (status, message) => {
      response.writeHead(status, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(message);
    };
    if (!enabled) return fail(404, "Transcript debugging is not enabled on this server.");
    const origin = new URL(getOrigin());
    // Defend the bearer-injecting route against remote access and DNS rebinding.
    if (
      origin.protocol !== "http:" ||
      origin.hostname !== "127.0.0.1" ||
      request.socket.remoteAddress !== "127.0.0.1" ||
      request.headers.host !== origin.host ||
      (request.headers.origin && request.headers.origin !== origin.origin) ||
      request.headers["sec-fetch-site"] === "cross-site"
    ) {
      return fail(403, "Open this page directly on the local 127.0.0.1 address.");
    }
    if (request.method !== "GET") return fail(405, "Only GET is supported.");
    const url = new URL(request.url, origin);
    const ids = url.searchParams.getAll("chat");
    const id = ids[0];
    if (ids.length !== 1 || !id || !/^[A-Za-z0-9_-]{1,256}$/.test(id)) {
      return fail(400, "Supply one chat ID: /debug?chat=<id>");
    }
    const connection = getConnection();
    if (!connection) return fail(503, "The chat server is restarting. Refresh shortly.");
    const cancelled = new AbortController();
    const cancel = () => cancelled.abort();
    response.once("close", cancel);
    void (async () => {
      try {
        const upstream = await fetch(
          `${connection.httpOrigin}/app/sessions/${encodeURIComponent(id)}/debug`,
          {
            headers: { Authorization: `Bearer ${connection.token}` },
            signal: AbortSignal.any([cancelled.signal, AbortSignal.timeout(30_000)]),
            redirect: "error",
          },
        );
        for (const name of [
          "content-type",
          "content-length",
          "cache-control",
          "content-security-policy",
          "referrer-policy",
          "x-content-type-options",
          "x-frame-options",
        ]) {
          const value = upstream.headers.get(name);
          if (value !== null) response.setHeader(name, value);
        }
        response.statusCode = upstream.status;
        if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), response);
        else response.end();
      } catch {
        if (response.destroyed) return;
        if (response.headersSent) response.destroy();
        else fail(502, "Could not load the transcript. The chat server may be restarting.");
      } finally {
        response.off("close", cancel);
      }
    })();
  };
}
