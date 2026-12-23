import {
  pluginHttp,
  pluginLifecycleRequestSchema,
  pageHttp as page, pluginPagePermissionSchema,
  pluginUpdateSchema,
} from "@promi/protocol";
import { revokeSettingsPluginApproval, settingsPluginActivation } from "../../system/plugins/code-consent.js";
import { describeError, json, readJsonBody, type HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

export function handlePluginStylesheetRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  if (pluginHttp.stylesheets.match(request.method, url?.pathname)) {
    json(response, 200, options.service.listPluginStylesheets());
    return true;
  }
  const run = jsonRoute(context);
  return run(pluginHttp.stylesheet, 404, (_, plugin) => options.service.readPluginStylesheet(plugin));
}

/** Plugin contributions, page permissions and bridges, lifecycle, and preferences. */
export function handlePluginRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  if (pluginHttp.contributions.match(request.method, url?.pathname)) {
    json(response, 200, options.service.listPluginContributions());
    return true;
  }
  const run = jsonRoute(context);
  if (run(pluginHttp.entry, 404, (_, plugin, id) => options.service.readPluginContributionEntry(plugin, id))) return true;
  const path = url?.pathname;
  const { service } = options;
  const unavailable = { status: 409, error: "Plugin page permissions unavailable" };
  const permission = service.pluginPagePermission;
  if (run(page.permission, 409, permission ? (_, plugin, id) => permission.call(service, plugin, id) : unavailable)) return true;
  if (page.approvals.match(request.method, path)) {
    json(response, 200, service.pluginPageApprovals?.() ?? { approvals: [] });
    return true;
  }
  const fingerprint = page.revoke.match(request.method, path)?.[0];
  // Only a literal fingerprint is a route. An encoded equivalent must still miss.
  if (fingerprint && pluginPagePermissionSchema.shape.fingerprint.safeParse(fingerprint).success) {
    const revoke = service.revokePluginPageApproval;
    return run(page.revoke, 409, revoke ? () => {
      revoke.call(service, fingerprint);
      return { revoked: true };
    } : unavailable);
  }
  const open = page.open.match(request.method, path);
  if (open) {
    void readJsonBody(request).then(value => {
      if (!service.openPluginPage) throw new Error(unavailable.error);
      const [chat, plugin, id] = open;
      json(response, page.open.status, service.openPluginPage(
        decodeURIComponent(chat), decodeURIComponent(plugin), decodeURIComponent(id), page.open.body.parse(value),
      ));
    }).catch(error => json(response, 409, { error: describeError(error) }));
    return true;
  }
  const tools = page.tools.match(request.method, path);
  if (tools) {
    // Closing the page aborts its fetch; stop the tools it started too.
    const abandoned = new AbortController();
    response.once("close", () => { if (!response.writableEnded) abandoned.abort(); });
    void readJsonBody(request, 2 * 1024 * 1024).then(async (value) => {
      if (!options.service.callPluginPageTools) throw new Error("Plugin page tools unavailable");
      const input = page.tools.body.parse(value);
      const results = await options.service.callPluginPageTools(decodeURIComponent(tools[0]), input.accessToken, input.calls, abandoned.signal);
      json(response, 200, page.tools.result.parse(results));
    }).catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  const save = page.save.match(request.method, path);
  const read = page.read.match(request.method, path);
  const bridge = save ?? read ?? page.close.match(request.method, path);
  if (bridge) {
    // Decode the session before validating access. Only saves require a writer before parsing.
    void readJsonBody(request, 6 * 1024 * 1024 + 16 * 1024).then(value => {
      const id = decodeURIComponent(bridge[0]);
      if (save) {
        if (!service.writePluginPageFile) throw new Error(unavailable.error);
        const input = page.save.body.parse(value);
        return json(response, page.save.status, service.writePluginPageFile(id, input.accessToken, input.content, input.revision));
      }
      const { accessToken } = (read ? page.read : page.close).body.parse(value);
      if (read) {
        if (!service.readPluginPageFile) throw new Error(unavailable.error);
        return json(response, page.read.status, service.readPluginPageFile(id, accessToken));
      }
      service.closePluginPage?.(id, accessToken);
      json(response, page.close.status, { closed: true });
    }).catch(error => json(response, 409, { error: describeError(error) }));
    return true;
  }
  if (request.method === "POST" && url?.pathname === "/app/plugins/lifecycle") {
    void readJsonBody(request)
      .then(async (value) => {
        const input = pluginLifecycleRequestSchema.parse(value);
        // Making a copy live from Settings is the person's own approval of that code, like the toggle.
        const approves = input.action === "activate" || input.action === "rollback" || input.action === "restore" ? input.plugin : undefined;
        const run = () => options.service.runPluginLifecycle(input);
        json(response, 200, await (approves ? settingsPluginActivation.run(approves, run) : run()));
      })
      .catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  const pluginMatch = /^\/app\/plugins\/([^/]+)$/.exec(url?.pathname ?? "");
  if (request.method === "PATCH" && pluginMatch?.[1]) {
    void readJsonBody(request)
      .then(async (value) => {
        const input = pluginUpdateSchema.parse(value);
        const id = decodeURIComponent(pluginMatch[1] as string);
        if (input.preference === "disabled") revokeSettingsPluginApproval(id);
        json(
          response,
          200,
          // Turning a plugin on here is the person's own approval of its code.
          await (input.preference === "enabled"
            ? settingsPluginActivation.run(id, () => options.service.updatePlugin(id, input))
            : options.service.updatePlugin(id, input)),
        );
      })
      .catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  return false;
}
