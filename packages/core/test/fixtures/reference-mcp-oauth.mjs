// Local issuer and resource gate for the HTTP reference server. Each code is single-use and bound to PKCE.
import { createHash, randomUUID } from "node:crypto";
import { text } from "node:stream/consumers";

export function referenceOAuth() {
  const refresh = new Set();
  let rotations = 0;
  const codes = new Map(), tokens = new Set(), clients = new Map();
  return async (request, response) => {
    const origin = `http://127.0.0.1:${request.socket.localPort}`;
    const url = new URL(request.url, origin);
    const json = (status, data, headers = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(JSON.stringify(data));
      return true;
    };
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      return json(200, { resource: origin + "/mcp", authorization_servers: [origin] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json(200, { issuer: origin, authorization_endpoint: origin + "/authorize", token_endpoint: origin + "/token",
        registration_endpoint: origin + "/register", grant_types_supported: ["authorization_code", "refresh_token"],
        response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"] });
    }
    if (url.pathname === "/register" && request.method === "POST") {
      const metadata = JSON.parse(await text(request));
      const redirect = metadata.redirect_uris?.[0];
      if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(redirect) || metadata.token_endpoint_auth_method !== "none") {
        return json(400, { error: "invalid_client_metadata" });
      }
      const client = randomUUID();
      clients.set(client, redirect);
      return json(201, { ...metadata, client_id: client });
    }
    if (url.pathname === "/authorize") {
      const params = url.searchParams, client = params.get("client_id"), uri = params.get("redirect_uri");
      if (!uri || !/^http:\/\/127\.0\.0\.1:\d+\//.test(uri) || (client !== "promi-fixture" && clients.get(client) !== uri) ||
          params.get("code_challenge_method") !== "S256" || !params.get("code_challenge")) return json(400, { error: "invalid_request" });
      const code = randomUUID(), redirect = new URL(uri);
      codes.set(code, { client, challenge: params.get("code_challenge"), redirect: redirect.href });
      redirect.searchParams.set("code", code);
      redirect.searchParams.set("state", params.get("state"));
      response.writeHead(302, { location: redirect.href });
      response.end();
      return true;
    }
    if (url.pathname === "/fixture/expire" && request.method === "POST") {
      tokens.clear();
      return json(200, { rotations });
    }
    if (url.pathname === "/token") {
      const body = new URLSearchParams(await text(request));
      if (body.get("grant_type") === "refresh_token") {
        if (!refresh.delete(body.get("refresh_token"))) return json(400, { error: "invalid_grant" });
        const token = randomUUID(), next = randomUUID();
        rotations++;
        refresh.add(next);
        tokens.add(`Bearer ${token}`);
        return json(200, { access_token: token, token_type: "Bearer", refresh_token: next, expires_in: 3600 });
      }
      const code = body.get("code"), issued = codes.get(code);
      codes.delete(code);
      if (!issued || issued.client !== body.get("client_id") || issued.redirect !== body.get("redirect_uri") ||
          issued.challenge !== createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url")) {
        return json(400, { error: "invalid_grant" });
      }
      // Only the refresh response is accepted by the resource server. The
      // original grant cannot authenticate, and its refresh token is single-use.
      if (issued.client === "promi-fixture") {
        const grant = randomUUID();
        refresh.add(grant);
        return json(200, { access_token: randomUUID(), token_type: "Bearer", refresh_token: grant, expires_in: 0 });
      }
      const token = randomUUID();
      tokens.add(`Bearer ${token}`);
      return json(200, { access_token: token, token_type: "Bearer", expires_in: 3600 });
    }
    if (url.pathname !== "/mcp") return json(404, {});
    if (!tokens.has(request.headers.authorization)) return json(401, {}, {
      "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    });
    return false;
  };
}
