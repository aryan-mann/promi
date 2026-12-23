import { pluginPagePolicy } from "../../system/plugins/pages/access.js";
import { vaultPreflight } from "../../vault/http.js";
import { htmlPreview, json, type HttpRouteContext } from "../http-helpers.js";

/** Capability-scoped documents and the Vault preflight, which carry no app bearer. */
export function handlePreAuthRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  const pluginDocumentMatch = /^\/app\/sessions\/([^/]+)\/plugin-pages\/([A-Za-z0-9_-]{43})$/.exec(url?.pathname ?? "");
  if (request.method === "GET" && pluginDocumentMatch?.[1] && pluginDocumentMatch[2]) {
    try {
      const document = options.service.consumePluginPage?.(decodeURIComponent(pluginDocumentMatch[1]), pluginDocumentMatch[2]);
      if (!document) json(response, 404, { error: "unknown_plugin_page" });
      else htmlPreview(response, document.html, document.policy);
    } catch { json(response, 404, { error: "unknown_plugin_page" }); }
    return true;
  }
  const htmlPreviewMatch = /^\/app\/sessions\/([^/]+)\/html-previews\/([A-Za-z0-9_-]{43})$/.exec(
    url?.pathname ?? "",
  );
  if (request.method === "GET" && htmlPreviewMatch?.[1] && htmlPreviewMatch[2]) {
    const sessionId = decodeURIComponent(htmlPreviewMatch[1]);
    const html = context.htmlPreviews.consume(sessionId, htmlPreviewMatch[2]);
    if (html === undefined) {
      try {
        const app = options.service.consumeMcpAppDocument?.(sessionId, htmlPreviewMatch[2]);
        if (app !== undefined) { htmlPreview(response, app, pluginPagePolicy(["scripts"])); return true; }
      } catch { /* An expired source also invalidates its document. */ }
      json(response, 404, { error: "unknown_html_preview" });
      return true;
    }
    htmlPreview(response, html);
    return true;
  }
  if (request.method === "OPTIONS" && (url?.pathname === "/app/vault" || url?.pathname.startsWith("/app/vault/"))) { vaultPreflight(request, response); return true; }
  return false;
}
