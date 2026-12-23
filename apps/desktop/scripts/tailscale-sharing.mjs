import { tailscaleSharingStatusSchema, tailscaleSharingUpdateSchema } from "./tailscale-sharing-wire.mjs";

const API = "/__promi/sharing";
const send = (response, status, value) => {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(value));
};
export function unsupportedSharing(message) {
  return { supported: false, revision: "unsupported", enabled: false, allowedLogin: "", origin: null, state: "off", message };
}

/** Only the authenticated LOCAL host can manage its Serve route. No commands/paths from clients. */
export function createSharingRequest({ controller, origin, authorized, generation, reason }) {
  return async (request, response) => {
    const path = request.url?.split("?")[0];
    if (path !== API && !path?.startsWith(`${API}/`)) return false;
    if (!authorized(request)) { send(response, 401, { error: "password_required" }); return true; }
    const expected = origin();
    if (request.headers.host !== new URL(expected).host || request.headers["sec-fetch-site"] === "cross-site"
        || (request.headers.origin && request.headers.origin !== expected)) {
      send(response, 403, { error: "same_origin_required" }); return true;
    }
    if (path !== API) { send(response, 404, { error: "not_found" }); return true; }
    if (request.method === "GET") {
      try { send(response, 200, tailscaleSharingStatusSchema.parse(controller ? await controller.status() : unsupportedSharing(reason))); }
      catch { send(response, 503, { error: "sharing_unavailable", message: "Remote access settings could not be read. Local access is unchanged." }); }
      return true;
    }
    if (!controller) { send(response, 409, { error: "sharing_unsupported" }); return true; }
    if (request.method !== "PUT" || request.headers.origin !== expected
        || request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
      send(response, 403, { error: "same_origin_json_required" }); return true;
    }
    if (generation && request.headers["x-promi-generation"] !== generation()) {
      send(response, 409, { error: "refresh_required" }); return true;
    }
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 2048) { send(response, 413, { error: "request_too_large" }); return true; }
        chunks.push(chunk);
      }
      const input = tailscaleSharingUpdateSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      // The generation may have changed while receiving the body. No stale mutation.
      if (generation && request.headers["x-promi-generation"] !== generation()) {
        send(response, 409, { error: "refresh_required" }); return true;
      }
      send(response, 200, tailscaleSharingStatusSchema.parse(await controller.update(input)));
    } catch {
      send(response, 409, { error: "sharing_update_rejected", message: "Remote access could not be changed. Read its status before trying again." });
    }
    return true;
  };
}
