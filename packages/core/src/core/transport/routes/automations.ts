import type { IncomingMessage } from "node:http";
import { automationHttp as automation } from "@promi/protocol";
import { z, ZodError } from "zod";
import { AutomationInputError } from "../../../features/automations/input.js";
import { describeError, json, readJsonBody, type HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

export function handleAutomationRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  const { service } = options;
  const run = jsonRoute(context);
  const { createAutomation: create, updateAutomation: update } = service;
  const unavailable = { status: 501, error: "automations_unavailable" };
  if (run(automation.create, 400, create ? input => create.call(service, input) : unavailable)
    || run(automation.update, 409, update
      ? (input, id) => update.call(service, id, input, automationRevision(request)) : unavailable)
    || run(automation.delete, 409, (_, id) => {
      if (!service.deleteAutomation) throw new Error("Automations are unavailable");
      service.deleteAutomation(id, automationRevision(request));
    })) return true;

  // Manual runs also accept no body, with a smaller limit and a distinct input error.
  const match = automation.run.match(request.method, url?.pathname);
  if (!match?.[0]) return false;
  const id = decodeURIComponent(match[0]);
  const hasBody = request.headers["transfer-encoding"] !== undefined || Number(request.headers["content-length"] ?? 0) > 0;
  void (hasBody ? readJsonBody(request, 32_000) : Promise.resolve({}))
    .then((body) => {
      if (!service.runAutomation) throw new Error("Automations are unavailable");
      const input = automation.run.body.parse(body);
      const result = service.runAutomation(id, automationRevision(request), input.arguments);
      json(response, automation.run.status, automation.run.result.parse(result));
    })
    .catch((error) => json(response,
      error instanceof ZodError || error instanceof AutomationInputError ? 400 : 409,
      { error: describeError(error) },
    ));
  return true;
}

function automationRevision(request: IncomingMessage): number {
  const header = z.string().regex(/^"[1-9][0-9]*"$/).parse(request.headers["if-match"]);
  return z.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(Number(header.slice(1, -1)));
}
