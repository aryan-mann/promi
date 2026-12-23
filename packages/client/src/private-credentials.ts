import {
  privateCredentialSelectionUpdateSchema, privateCredentialSlotStateSchema,
  type CoreConnection, type PrivateCredentialSelectionUpdate, type PrivateCredentialSlotState,
} from "@promi/protocol";
import { authenticatedUrl, coreFetch, CoreHttpError } from "./index.js";

/** References/proofs only, never a credential-value or credential-read route. */
async function request(connection: CoreConnection, path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
  // The token also rides in the URL, like every other client call, so the browser's
  // cross-origin preflight (which carries no Authorization header) is authorized.
  const url = authenticatedUrl(`${connection.httpOrigin}/app/private-credentials${path}`, connection.token);
  const response = await coreFetch(url, {
    method, signal, cache: "no-store",
    headers: { Authorization: `Bearer ${connection.token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // Preserve safe HTTP classification without parsing or reflecting upstream diagnostics.
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new CoreHttpError("Could not update the Vault selection. Refresh, unlock the Vault, and try again.", response.status);
  }
  return response.json();
}
export async function fetchPrivateCredentialSlots(connection: CoreConnection, signal?: AbortSignal): Promise<PrivateCredentialSlotState[]> {
  return privateCredentialSlotStateSchema.array().parse(await request(connection, "", "GET", undefined, signal));
}
export async function updatePrivateCredentialSlot(connection: CoreConnection, slot: string, update: PrivateCredentialSelectionUpdate, signal?: AbortSignal): Promise<PrivateCredentialSlotState> {
  return privateCredentialSlotStateSchema.parse(await request(connection, `/${encodeURIComponent(slot)}`, "PATCH", privateCredentialSelectionUpdateSchema.parse(update), signal));
}
