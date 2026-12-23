import {
  commandHttp as command,
  appInteractionResponseSchema,
} from "@promi/protocol";
import { describeError, json, productMutationStatus, readJsonBody, type HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

/** Pending interaction responses, slash commands, and composer completions. */
export function handleInteractionRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  const interactionMatch = /^\/app\/interactions\/([^/]+)\/respond$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && interactionMatch?.[1]) {
    void readJsonBody(request)
      .then((value) => {
        const parsed = appInteractionResponseSchema.safeParse(value);
        if (!parsed.success) throw new Error("Invalid interaction response");
        const pathId = decodeURIComponent(interactionMatch[1] as string);
        if (parsed.data.interactionId !== pathId) throw new Error("Interaction ID does not match request path");
        options.interactions.respond(parsed.data);
        json(response, 200, { id: pathId });
      })
      .catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  const { service } = options;
  const run = jsonRoute(context);
  if (run(command.list, 409, (_, id) => service.listCommands(id))
    || run(command.completions, productMutationStatus, (input, id) =>
      service.listCommandCompletions(id, input.command, input.prefix))
    || run(command.autocomplete, 409, (_, id) => service.composerAutocomplete(id))
    || run(command.complete, productMutationStatus, (input, id) => service.completeComposer(id, input))) return true;

  const { suggestions } = command;
  const match = suggestions.match(request.method, url?.pathname);
  if (!match?.[0]) return false;
  const id = decodeURIComponent(match[0]);
  // A newer keystroke aborts the browser's fetch; stop asking the provider too.
  const abandoned = new AbortController();
  response.once("close", () => { if (!response.writableEnded) abandoned.abort(); });
  void readJsonBody(request)
    .then(value => service.composerSuggestions(id, suggestions.body.parse(value), abandoned.signal))
    .then(result => json(response, suggestions.status, suggestions.result.parse(result)))
    .catch(error => json(response, productMutationStatus(error), { error: describeError(error) }));
  return true;
}
