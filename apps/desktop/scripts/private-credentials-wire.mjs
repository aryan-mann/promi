/** Reject insecure remote private-entry traffic before a proxy can rewrite its Origin. */
export function guardPrivateCredentials(request, response, expectedOrigin, trustedProxyOrigin) {
  let expected;
  let path;
  try { expected = new URL(expectedOrigin); path = new URL(request.url ?? "/", expected).pathname; }
  catch { return false; }
  if (path !== "/app/vault" && !path.startsWith("/app/vault/")) return false;
  const localPeer = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress);
  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(expected.hostname);
  // A dedicated Serve ingress can carry externally terminated TLS. The host supplies
  // this context only after its owner gate; X-Forwarded-Proto is never authority.
  // Like loopback auth generally, this does not isolate malicious same-UID processes.
  const secure = expected.protocol === "https:" && (request.socket.encrypted === true
    || (localPeer && trustedProxyOrigin === expected.origin));
  const local = expected.protocol === "http:" && localHost && localPeer;
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(request.method ?? "GET");
  const origin = request.headers.origin;
  const allowed = (secure || local) && request.headers.host === expected.host
    && request.headers["sec-fetch-site"] !== "cross-site"
    && (!origin || origin === expected.origin)
    && (!mutating || (origin === expected.origin && request.headers["content-type"]?.split(";")[0]?.trim() === "application/json"));
  if (allowed) return false;
  const body = JSON.stringify({ error: "secure_same_origin_entry_required" });
  response.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store", "Content-Length": String(Buffer.byteLength(body)) });
  response.end(body);
  return true;
}
