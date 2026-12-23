import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { handleComputerHttp, isComputerHttpPath } from "../../system/contributions/computer-http.js";
import { handleVaultRequest } from "../../vault/http.js";
import { describeError, json, readJsonBody, type HttpRouteContext } from "../http-helpers.js";

/** Host-owned endpoints: computers, the Vault, lifecycle drain, and liveness. */
export function handleHostRoutes(context: HttpRouteContext): boolean | Promise<true> {
  const { request, response, url, options } = context;
  if (url && isComputerHttpPath(url.pathname)) {
    if (request.headers.authorization !== `Bearer ${options.token}`) { json(response, 401, { error: "unauthorized" }); return true; }
    void handleComputerHttp(request, response, url, options.service.computerService?.());
    return true;
  }
  if (url?.pathname === "/app/vault" || url?.pathname.startsWith("/app/vault/")) {
    const vault = options.service.vault;
    if (!vault) { json(response, 404, { error: "not_found" }); return true; }
    if (request.headers.authorization !== `Bearer ${options.token}`) { json(response, 401, { error: "unauthorized" }); return true; }
    const submit = options.service.submitVaultInput;
    void handleVaultRequest(request, response, url, {
      vault, limiter: context.vaultAttemptLimiter,
      ...(submit ? { submitInput: (id, input) => submit.call(options.service, id, input) } : {}),
    }).catch(() => { if (!response.headersSent) json(response, 503, { error: "vault_unavailable" }); else response.destroy(); });
    return true;
  }
  if (url?.pathname === "/app/lifecycle/drain") return lifecycleDrain(context, url);
  if (request.method === "GET" && url?.pathname === "/health") {
    json(response, 200, { ok: true });
    return true;
  }
  return false;
}

async function lifecycleDrain(context: HttpRouteContext, url: URL): Promise<true> {
  const { request, response, options } = context;
  const key = options.lifecycleKey;
  const drain = options.lifecycleDrain;
  if (!key || !drain) { json(response, 404, { error: "not_found" }); return true; }
  const provided = request.headers["x-promi-lifecycle-key"];
  // Unlike ordinary app requests, this private host endpoint requires a bearer header.
  const bearer = request.headers.authorization;
  const valid = typeof provided === "string" && Buffer.byteLength(provided) === Buffer.byteLength(key)
    && timingSafeEqual(Buffer.from(provided), Buffer.from(key));
  if (!valid || bearer !== `Bearer ${options.token}`) {
    json(response, 401, { error: "unauthorized" }); return true;
  }
  let paused: boolean | undefined;
  let drainOptions: { notice?: true; interrupt?: string } | undefined;
  if (request.method === "POST") {
    try {
      const input = z.union([z.object({ paused: z.boolean() }).strict(), z.object({ paused: z.literal(true), notice: z.literal(true) }).strict(),
        z.object({ paused: z.literal(true), interrupt: z.uuid() }).strict()]).parse(await readJsonBody(request, 1_000));
      paused = input.paused;
      if ("notice" in input || "interrupt" in input) drainOptions = input;
    }
    catch (error) { json(response, 400, { error: describeError(error) }); return true; }
  } else if (request.method !== "GET") {
    json(response, 405, { error: "method_not_allowed" }); return true;
  }
  try { json(response, 200, { ...await drain(paused, drainOptions), ...(request.method === "GET" && url.searchParams.get("capabilities") === "1" ? { gracefulInterrupt: true } : {}) }); }
  catch { json(response, 503, { error: "Application drain state unavailable" }); }
  return true;
}
