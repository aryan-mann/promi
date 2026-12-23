import {
  settingsHttp as settings,
  MAX_SKILL_DOCUMENT_BYTES,
  securityHttp as security,
} from "@promi/protocol";
import { ToolPolicyConflictError } from "../../security/tool-policies.js";
import { AppError } from "../errors.js";
import { describeError, json, readJsonBody, type HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

/** Product configuration, security policies, personalization, and skills. */
export function handleSettingsRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  const { service } = options;
  const run = jsonRoute(context);
  const path = url?.pathname;
  // Keep synchronous reads behind the listener's generic error response.
  if (security.policies.match(request.method, path)) {
    json(response, 200, security.policies.result.parse(service.securitySettings()));
    return true;
  }
  if (security.classifiers.match(request.method, path)) {
    json(response, 200, security.classifiers.result.parse({ classifiers: service.securityClassifiers() }));
    return true;
  }
  const status = (error: unknown) => error instanceof ToolPolicyConflictError ? 409
    : error instanceof AppError && error.code === "not_found" ? 404 : 400;
  if (run(security.save, error => error instanceof ToolPolicyConflictError ? 409 : 400,
    update => service.updateSecurityPolicies(update), 512 * 1024)) return true;
  if (security.test.match(request.method, path)) {
    const controller = new AbortController();
    response.on("close", () => { if (!response.writableFinished) controller.abort(); });
    return run(security.test, 400, input => service.testSecurity(input, controller.signal), 512 * 1024);
  }
  const chat = security.chat.match(request.method, path) ?? security.saveChat.match(request.method, path);
  if (chat) {
    const id = decodeURIComponent(chat[0]);
    if (request.method === "GET") {
      try { json(response, 200, security.chat.result.parse(service.chatSecurity(id))); }
      catch (error) { json(response, status(error), { error: describeError(error) }); }
      return true;
    }
    // The service checks chat existence first and always uses the path ID, never a body ID.
    void readJsonBody(request, 64 * 1024)
      .then(value => json(response, 200, service.updateChatSecurity(id, value)))
      .catch(error => json(response, status(error), { error: describeError(error) }));
    return true;
  }
  const { readSkillDocument: read, saveSkillDocument: save } = service;
  const unavailable = { status: 404, error: "Skill editor unavailable" };
  return run(settings.updateConfig, 400, update => service.updateConfig(update))
    || run(settings.userInfo, 500, () => service.getUserInfo())
    || run(settings.updateUserInfo, 409, update => service.updateUserInfo(update))
    || run(settings.skillDocument, 409, read ? (_, id) => read.call(service, id) : unavailable)
    || run(settings.saveSkill, 409, save ? (update, id) => save.call(service, id, update) : unavailable,
      6 * MAX_SKILL_DOCUMENT_BYTES + 1024)
    || run(settings.updateSkill, 409, (update, id) => service.updateSkill(id, update));
}
