import {
  mcpServerEnabledRequestSchema, mcpEnabledResultSchema, mcpReconnectRequestSchema, mcpReconnectResultSchema,
  mcpSignInCardRequestSchema,
  mcpSignInRequestSchema,
  mcpSignInResultSchema,
  modelCatalogRefreshRequestSchema,
  modelCatalogRefreshResultSchema,
  modelProviderOAuthResponseSchema,
  modelProviderSelectionRequestSchema,
  modelProviderStateSchema,
  modelProviderUpdateSchema,
  privateCredentialSelectionUpdateSchema,
  privateCredentialSlotStateSchema,
} from "@promi/protocol";
import { z } from "zod";
import { describeError, json, readJsonBody, type HttpRouteContext } from "../http-helpers.js";
import { PluginIdleWindowTimeout } from "../../system/product-tools/platform-publication.js";
import { AppError } from "../errors.js";

/** Model providers and their sign-in, private credential selections, and service connections. */
export function handleModelRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  if (request.method === "POST" && url?.pathname === "/app/models/refresh") {
    void readJsonBody(request)
      .then((value) => modelCatalogRefreshRequestSchema.parse(value))
      .then((input) => options.service.refreshModelCatalog(input.provider))
      .then((result) => json(response, 200, modelCatalogRefreshResultSchema.parse(result)))
      .catch(() => json(response, 409, { error: "Could not refresh model lists. Another refresh may be running." }));
    return true;
  }
  if (request.method === "GET" && url?.pathname === "/app/private-credentials") {
    const list = options.service.privateCredentialSlots;
    if (!list) { json(response, 503, { error: "Private credential selections are unavailable." }); return true; }
    void list.call(options.service)
      .then(result => json(response, 200, privateCredentialSlotStateSchema.array().parse(result)))
      .catch(() => json(response, 409, { error: "Could not check private credential selections." }));
    return true;
  }
  const privateSlotMatch = /^\/app\/private-credentials\/([^/]+)$/.exec(url?.pathname ?? "");
  if (request.method === "PATCH" && privateSlotMatch?.[1]) {
    const update = options.service.updatePrivateCredentialSlot;
    if (!update) { json(response, 503, { error: "Private credential selections are unavailable." }); return true; }
    const abandoned = new AbortController();
    response.once("close", () => { if (!response.writableEnded) abandoned.abort(); });
    void readJsonBody(request).then(async value => {
      const input = privateCredentialSelectionUpdateSchema.parse(value);
      const result = await update.call(options.service, decodeURIComponent(privateSlotMatch[1]!), input, { signal: abandoned.signal });
      if (!abandoned.signal.aborted) json(response, 200, privateCredentialSlotStateSchema.parse(result));
    }).catch(() => {
      if (!abandoned.signal.aborted) json(response, 409, { error: "Could not update this Vault selection. Refresh, unlock the Vault, and try again." });
    });
    return true;
  }
  const modelProviderMatch = /^\/app\/models\/providers\/([^/]+)$/.exec(url?.pathname ?? "");
  if (request.method === "PATCH" && modelProviderMatch?.[1]) {
    const abandoned = new AbortController();
    response.once("close", () => { if (!response.writableEnded) abandoned.abort(); });
    void readJsonBody(request)
      .then(async (value) => {
        const input = modelProviderUpdateSchema.parse(value);
        const id = decodeURIComponent(modelProviderMatch[1] as string);
        const result = await options.service.updateModelProvider(id, input, { signal: abandoned.signal });
        if (!abandoned.signal.aborted) json(response, 200, result);
      })
      .catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  const modelProviderSelectionMatch =
    /^\/app\/models\/providers\/([^/]+)\/selection$/.exec(url?.pathname ?? "");
  if (modelProviderSelectionMatch?.[1] && request.method === "POST") {
    const id = decodeURIComponent(modelProviderSelectionMatch[1]);
    void readJsonBody(request)
      .then((value) => modelProviderSelectionRequestSchema.parse(value))
      .then((input) => options.service.selectModelProvider(id, input.modelId))
      .then((provider) => json(response, 200, modelProviderStateSchema.parse(provider)))
      .catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  const mcpSignOut = /^\/app\/connections\/([^/]+)\/sign-out$/.exec(url?.pathname ?? "");
  if (mcpSignOut?.[1] && request.method === "POST") {
    const server = mcpSignOut[1];
    response.setHeader("Cache-Control", "no-store");
    void readJsonBody(request, 1024).then(async value => {
      if (!options.service.signOutMcp) throw new Error("Service sign-out unavailable.");
      const { revision } = z.object({ revision: z.uuid() }).strict().parse(value);
      await options.service.signOutMcp(decodeURIComponent(server), revision);
      json(response, 200, { status: "finished" });
    }).catch((error) => json(response, 409, { error: error instanceof PluginIdleWindowTimeout || error instanceof AppError ? error.message : "Could not complete sign-out. Refresh the connection status before trying again." }));
    return true;
  }
  const mcpSignIn = /^\/app\/connections\/([^/]+)\/oauth$/.exec(url?.pathname ?? "");
  if (mcpSignIn?.[1] && request.method === "POST") {
    const server = mcpSignIn[1];
    response.setHeader("Cache-Control", "no-store");
    void readJsonBody(request, 24_000).then(async value => {
      if (!options.service.updateMcpSignIn) throw new Error("Service sign-in unavailable.");
      const name = decodeURIComponent(server), card = mcpSignInCardRequestSchema.safeParse(value);
      if (card.success) {
        const actions = options.interactions.actions;
        if (!actions) throw new Error("Sign-in card unavailable.");
        json(response, 200, mcpSignInResultSchema.parse(await actions.updateSignIn(card.data.cardId, name, card.data.request)));
        return;
      }
      const result = await options.service.updateMcpSignIn(name, mcpSignInRequestSchema.parse(value));
      json(response, 200, mcpSignInResultSchema.parse(result));
    }).catch((error) => json(response, 409, { error: error instanceof PluginIdleWindowTimeout || error instanceof AppError ? error.message : "Could not update sign-in. Check the redirect URL or start again." }));
    return true;
  }
  const reconnect = /^\/app\/connections\/([^/]+)\/reconnect$/.exec(url?.pathname ?? "");
  if (reconnect?.[1] && request.method === "POST") {
    const server = reconnect[1];
    void readJsonBody(request, 1_000).then(async value => {
      if (!options.service.reconnectMcpServer) throw new Error("Connection unavailable.");
      const { revision } = mcpReconnectRequestSchema.parse(value);
      await options.service.reconnectMcpServer(decodeURIComponent(server), revision);
      json(response, 200, mcpReconnectResultSchema.parse({ accepted: true }));
    }).catch((error) => json(response, 409, { error: error instanceof PluginIdleWindowTimeout || error instanceof AppError ? error.message : "Reconnect unavailable. Wait for any pending action, then run /reload to refresh connections." }));
    return true;
  }
  const mcpEnabled = /^\/app\/connections\/([^/]+)\/enabled$/.exec(url?.pathname ?? "");
  if (mcpEnabled?.[1] && request.method === "POST") {
    const server = mcpEnabled[1];
    void readJsonBody(request, 1_000).then(async value => {
      if (!options.service.updateMcpServerEnabled) throw new Error("Plugin connections unavailable.");
      const input = mcpServerEnabledRequestSchema.parse(value);
      json(response, 200, mcpEnabledResultSchema.parse(await options.service.updateMcpServerEnabled(decodeURIComponent(server), input.enabled, input.revision, input.background)));
    }).catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  const modelProviderOAuthMatch =
    /^\/app\/models\/providers\/([^/]+)\/oauth$/.exec(url?.pathname ?? "");
  if (modelProviderOAuthMatch?.[1] && request.method === "POST") {
    void readJsonBody(request)
      .then((value) => {
        const input = modelProviderOAuthResponseSchema.parse(value);
        const id = decodeURIComponent(modelProviderOAuthMatch[1] as string);
        json(response, 200, options.service.respondToModelProviderOAuth(id, input.code));
      })
      .catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  if (modelProviderOAuthMatch?.[1] && request.method === "DELETE") {
    try {
      const id = decodeURIComponent(modelProviderOAuthMatch[1] as string);
      json(response, 200, options.service.cancelModelProviderOAuth(id));
    } catch (error) {
      json(response, 409, { error: describeError(error) });
    }
    return true;
  }
  return false;
}
