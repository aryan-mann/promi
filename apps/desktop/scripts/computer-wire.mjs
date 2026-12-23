/** Check the public browser origin before the authenticated proxy rewrites it for loopback. */
export function guardComputerRequests(request, response, expectedOrigin, trustedProxyOrigin) {
  let expected, path;
  try { expected = new URL(expectedOrigin); path = new URL(request.url ?? "/", expected).pathname; }
  catch { return false; }
  if (path !== "/app/plugins/computer-providers" && !/^\/app\/sessions\/[^/]+\/computers(?:\/|$)/u.test(path)) return false;
  const localPeer = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress);
  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(expected.hostname);
  // Explicit dedicated Serve transport context, never client forwarding headers.
  const secure = expected.protocol === "https:" && (request.socket.encrypted === true
    || (localPeer && trustedProxyOrigin === expected.origin));
  const local = expected.protocol === "http:" && localHost && localPeer;
  const read = request.method === "GET" || request.method === "HEAD";
  const allowed = (secure || local) && request.headers.host === expected.host
    && request.headers["sec-fetch-site"] !== "cross-site"
    && (!request.headers.origin || request.headers.origin === expected.origin)
    && (read || (request.method === "POST" && request.headers.origin === expected.origin
      && request.headers["content-type"]?.split(";")[0]?.trim() === "application/json"));
  if (allowed) return false;
  response.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify({ error: "secure_same_origin_computer_access_required" }));
  return true;
}
