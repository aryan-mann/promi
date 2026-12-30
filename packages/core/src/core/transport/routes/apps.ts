import { designAssetsHttp, mcpAppRequestSchema, mcpAppViewScopeSchema, pluginHttp } from "@promi/protocol";
import { ZodError } from "zod";
import { AppError } from "../errors.js";
import { BodyTooLargeError, describeError, json, readRawBody, type HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

/** MCP App views, canvas presentations, and plugin panels attached to a chat. */
export function handleAppRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  const appView = /^\/app\/sessions\/([^/]+)\/mcp-apps\/([^/]+)\/view$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && appView?.[1] && appView[2]) {
    try {
      const view = options.service.openMcpAppView?.(decodeURIComponent(appView[1]), decodeURIComponent(appView[2]));
      if (view) { json(response, 200, view); return true; }
    } catch { /* The chat or the source has retired. */ }
    json(response, 404, { error: "unknown_mcp_app" });
    return true;
  }
  const mcpAppCall = /^\/app\/sessions\/([^/]+)\/mcp-apps\/([^/]+)\/(request|view\/close)$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && mcpAppCall?.[1] && mcpAppCall[2]) {
    const chatPath = mcpAppCall[1], appPath = mcpAppCall[2], action = mcpAppCall[3];
    const controller = new AbortController();
    const abandon = () => controller.abort();
    response.once("close", abandon);
    void readRawBody(request, 64 * 1024).then(async raw => {
      const body: unknown = JSON.parse(raw.toString("utf8"));
      const chat = decodeURIComponent(chatPath), app = decodeURIComponent(appPath);
      if (action === "view/close") {
        const { viewToken } = mcpAppViewScopeSchema.parse(body);
        const closed = options.service.closeMcpAppView?.(chat, app, viewToken) ?? false;
        json(response, 200, { closed });
        return;
      }
      const call = mcpAppRequestSchema.parse(body);
      const work = options.service.requestMcpApp;
      if (!work) throw new AppError("not_found", "This app view has ended.");
      const result = await work.call(options.service, chat, app, call, controller.signal);
      if (!controller.signal.aborted) json(response, 200, result);
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof AppError) {
        const status = error.code === "not_found" ? 404 : error.code === "busy" ? 429 : 400;
        json(response, status, { error: error.message });
      } else {
        const status = error instanceof BodyTooLargeError ? 413 : error instanceof ZodError || error instanceof SyntaxError ? 400 : 409;
        json(response, status, { error: "The app request could not complete." });
      }
    }).finally(() => response.off("close", abandon));
    return true;
  }
  const mcpAppCloseMatch = /^\/app\/sessions\/([^/]+)\/mcp-apps\/([^/]+)\/close$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && mcpAppCloseMatch?.[1] && mcpAppCloseMatch[2]) {
    json(response, 200, options.service.closeMcpApp(
      decodeURIComponent(mcpAppCloseMatch[1]),
      decodeURIComponent(mcpAppCloseMatch[2]),
    ));
    return true;
  }
  const presentationOpenedMatch = /^\/app\/sessions\/([^/]+)\/canvas-presentations\/([^/]+)\/opened$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && presentationOpenedMatch?.[1] && presentationOpenedMatch[2]) {
    json(response, 200, options.service.markCanvasPresentationOpened(
      decodeURIComponent(presentationOpenedMatch[1]),
      decodeURIComponent(presentationOpenedMatch[2]),
    ));
    return true;
  }
  const run = jsonRoute(context);
  return run(designAssetsHttp, 503, () => ({ path: context.designPath }))
    || run(pluginHttp.panel, 404, (_, sessionId, plugin, id) => options.service.resolvePluginPanelFile(sessionId, plugin, id));
}
