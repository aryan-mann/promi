import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import type { NativeContext, NativeCredentialFetchInit, NativePluginHost } from "./plugin-contract.js";

/** Host services a plugin tool can call through `host.call` (or the helpers below). */
export const PLUGIN_HOST_SERVICES = Object.freeze({
  credentialStatus: "promi.credentials.status",
  modelAuthorize: "promi.models.authorize",
});

/**
 * Whether the Vault can fulfil what the plugin's `apiKey` setting asks for (a `"format": "secret-ref"`
 * field whose `credentialEndpoint` host, plus any `credentialHosts`, the key must allow). The plugin
 * never sees the key itself.
 * - `ready`: a key is chosen, approved for this plugin, and allowed on every host it needs.
 * - `not-configured`: no key is chosen.
 * - `locked`: the Vault is locked.
 * - `approval-required`: a key is named but not approved for this plugin version or destination.
 * - `missing-hosts`: the chosen key isn't allowed on all the hosts the plugin needs.
 * - `unavailable`: the plugin has no such setting, or is off.
 */
export type NativeCredentialStatus = "ready" | "not-configured" | "locked" | "approval-required" | "missing-hosts" | "unavailable";

/** No usable key, so nothing was sent. `status` says why. */
export class CredentialUnavailableError extends Error {
  override name = "CredentialUnavailableError";
  constructor(readonly status: Exclude<NativeCredentialStatus, "ready">, message = `No usable key (${status})`) { super(message); }
}

const statuses = new Set<NativeCredentialStatus>(["ready", "not-configured", "locked", "approval-required", "missing-hosts", "unavailable"]);
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Check the key chosen for this plugin's `apiKey` setting, without using or seeing it. */
export async function credentialStatus(host: NativePluginHost, api: ToolExecutionApi, context: NativeContext): Promise<NativeCredentialStatus> {
  const status = record(await host.call(api, PLUGIN_HOST_SERVICES.credentialStatus, {}, context)).status;
  return typeof status === "string" && statuses.has(status as NativeCredentialStatus) ? status as NativeCredentialStatus : "unavailable";
}

/**
 * `fetch`, with the key chosen for this plugin's `apiKey` setting attached by Promi. Any https://
 * address on a host the plugin declared and the key allows; any method, headers and body (text,
 * bytes, FormData, streams with `duplex: "half"`); a normal streamed `Response` back.
 *
 * - The key goes where the manifest's `credentialAuth` says (default `Authorization: Bearer`).
 *   Don't set that header or query parameter yourself.
 * - Throws `CredentialUnavailableError` when no usable key is chosen (nothing is sent), and an error
 *   naming the host when it isn't allowed. Redirects are followed only to allowed hosts.
 * - A response that contains the key is cut off with an error.
 */
export async function credentialFetch(host: NativePluginHost, api: ToolExecutionApi, input: string | URL | Request, init: NativeCredentialFetchInit | undefined, context: NativeContext): Promise<Response> {
  if (typeof host.credentialFetch !== "function") throw new CredentialUnavailableError("unavailable", "This Promi version can't send keyed requests");
  return host.credentialFetch(api, input, init, context);
}

/**
 * Confirm the person has turned on this model in Promi before the plugin uses it (for example a
 * search model chosen in the plugin's settings). Throws when it isn't. Promi keeps checking for the
 * rest of the tool call, so turning the model off stops the call.
 */
export async function authorizeModel(host: NativePluginHost, api: ToolExecutionApi, model: { readonly provider: string; readonly id: string }, context: NativeContext): Promise<void> {
  const reply = record(await host.call(api, PLUGIN_HOST_SERVICES.modelAuthorize, { provider: model.provider, modelId: model.id }, context));
  if (reply.allowed !== true) throw new Error("This model isn't turned on in Promi");
}
