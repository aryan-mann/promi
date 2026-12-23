import {
  appReloadResultSchema,
  chatSearchQuerySchema,
  coreStateEnvelopeSchema,
  coreStateSectionSchema,
  piSessionImportCandidatesSchema,
  piSessionImportRequestSchema,
  unreadableSettingsFileSchema,
} from "@promi/protocol";
import { ZodError } from "zod";
import { describeError, json, readJsonBody, type HttpRouteContext } from "../http-helpers.js";

/** Revisioned state sections, chat search, Pi imports, and reload. */
export function handleStateRoutes(context: HttpRouteContext): boolean | Promise<true> {
  const { request, response, url, options } = context;
  if (request.method === "GET" && url?.pathname.startsWith("/app/state/")) {
    const section = coreStateSectionSchema.safeParse(url.pathname.slice("/app/state/".length));
    if (!section.success) {
      json(response, 404, { error: "unknown_state_section" });
      return true;
    }
    json(response, 200, coreStateEnvelopeSchema.parse(options.appState.snapshotSection(section.data)));
    return true;
  }
  if (request.method === "GET" && url?.pathname === "/app/chats/search") return searchChats(context, url);
  if (request.method === "GET" && url?.pathname === "/app/sessions/import/pi") {
    void options.service.listPiSessionImports()
      .then((result) => json(response, 200, piSessionImportCandidatesSchema.parse(result)))
      .catch((error) => json(response, 500, { error: describeError(error) }));
    return true;
  }
  if (request.method === "POST" && url?.pathname === "/app/sessions/import/pi") {
    const hasBody = request.headers["transfer-encoding"] !== undefined || Number(request.headers["content-length"] ?? 0) > 0;
    void (hasBody ? readJsonBody(request, 1024 * 1024) : Promise.resolve({}))
      .then((body) => options.service.importPiSessions(piSessionImportRequestSchema.parse(body).ids))
      .then((result) => json(response, 200, result))
      .catch((error) => json(response, error instanceof ZodError ? 400 : 500, { error: describeError(error) }));
    return true;
  }
  if (request.method === "POST" && url?.pathname === "/app/reload") {
    void options.service
      .reloadExtensions()
      .then((reloaded) => json(response, 200, appReloadResultSchema.parse({ reloaded })))
      .catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  const settingsFileReset = /^\/app\/settings-files\/([a-z-]+)\/reset$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && settingsFileReset) {
    const file = unreadableSettingsFileSchema.shape.file.safeParse(settingsFileReset[1]);
    if (!file.success) {
      json(response, 404, { error: "Unknown settings file" });
      return true;
    }
    void options.service
      .resetUnreadableSettingsFile(file.data)
      .then((reloaded) => json(response, 200, appReloadResultSchema.parse({ reloaded })))
      .catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  return false;
}

async function searchChats(context: HttpRouteContext, url: URL): Promise<true> {
  const { response, options } = context;
  const input = chatSearchQuerySchema.safeParse({
    query: url.searchParams.get("query"),
  });
  if (!input.success) {
    json(response, 400, { error: "Enter a search query" });
    return true;
  }
  json(response, 200, {
    results: await options.service.searchChats(input.data.query),
  });
  return true;
}
