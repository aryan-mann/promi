// Local issuer and resource gate for the HTTP reference server. Each code is single-use and bound to PKCE.
import { createHash, randomUUID } from "node:crypto";
import { text } from "node:stream/consumers";

export function referenceOAuth() {
  const codes = new Map(), tokens = new Set();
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
        grant_types_supported: ["authorization_code"], response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"] });
    }
    if (url.pathname === "/authorize") {
      const params = url.searchParams;
      if (params.get("client_id") !== "promi-fixture" || params.get("code_challenge_method") !== "S256") return json(400, { error: "invalid_request" });
      const code = randomUUID(), redirect = new URL(params.get("redirect_uri"));
      codes.set(code, { challenge: params.get("code_challenge"), redirect: redirect.href });
      redirect.searchParams.set("code", code);
      redirect.searchParams.set("state", params.get("state"));
      response.writeHead(302, { location: redirect.href });
      response.end();
      return true;
    }
    if (url.pathname === "/token") {
      const body = new URLSearchParams(await text(request));
      const code = body.get("code"), issued = codes.get(code);
      codes.delete(code);
      if (!issued || issued.redirect !== body.get("redirect_uri") || issued.challenge !== createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url")) {
        return json(400, { error: "invalid_grant" });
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
