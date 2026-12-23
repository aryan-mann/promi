import type { HttpEndpoint } from "@promi/protocol";
import { describeError, json, readJsonBody, type HttpRouteContext } from "../http-helpers.js";

/** Only for ordinary authenticated JSON operations with a public { error: message } failure. */
export function jsonRoute({ request, response, url }: HttpRouteContext) {
  return function run<Input, Output, Params extends string[]>(
    endpoint: HttpEndpoint<Input, Output, Params>,
    failure: number | ((error: unknown) => number),
    handle: NoInfer<(input: Input, ...ids: Params) => Output | Promise<Output>> | { status: number; error: string },
    maxBytes?: number,
  ): boolean {
    const ids = endpoint.match(request.method, url?.pathname);
    if (!ids) return false;

    // An absent capability takes precedence over validation of its input.
    if (typeof handle !== "function") {
      json(response, handle.status, { error: handle.error });
      return true;
    }
    const respond = async (params: Params) => {
      const body = endpoint.hasBody ? await readJsonBody(request, maxBytes) : undefined;
      const input = endpoint.body.parse(body);
      for (const [i, id] of params.entries()) params[i] = decodeURIComponent(id);
      const value = await handle(input, ...params);
      if (endpoint.status === 204) {
        response.writeHead(204, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }).end();
      } else {
        json(response, endpoint.status, endpoint.result.parse(value));
      }
    };
    void respond(ids).catch(error => json(response, typeof failure === "number" ? failure : failure(error), {
      error: describeError(error),
    }));
    return true;
  };
}
