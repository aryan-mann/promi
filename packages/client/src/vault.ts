import {
  PROMI_APP_CONTRACT_VERSION,
  vaultStatusSchema, vaultKeyListSchema, vaultEntryMetadataSchema,
  vaultHardwarePreparationSchema, vaultHardwareCapsuleSchema,
  type VaultAutoLock, type CoreConnection, type VaultStatus, type VaultKeyList, type VaultEntryMetadata,
} from "@promi/protocol";
import { coreFetch } from "./index.js";

/** No replay, response-body diagnostics, or credential-bearing URL parameters. */
async function privateVaultRequest(connection: CoreConnection, path: string, method = "GET", body?: object): Promise<unknown> {
  const url = new URL(`/app/vault${path}`, connection.httpOrigin);
  url.searchParams.set("contract", String(PROMI_APP_CONTRACT_VERSION));
  const response = await coreFetch(url, {
    method,
    headers: { Authorization: `Bearer ${connection.token}`, "Content-Type": "application/json" },
    cache: "no-store",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, 120_000);
  if (!response.ok) {
    const messages: Record<number, string> = {
      400: "Check the vault details and try again.",
      401: "Sign in to Promi again.",
      403: "Use a secure connection to manage the vault.",
      404: "This vault key is no longer available.",
      409: "The vault changed. Refresh and try again.",
      423: "Unlock the vault to continue.",
      429: "Wait a moment before trying again.",
      503: "Vault encryption is unavailable. Your saved vault was not changed.",
    };
    throw new Error(messages[response.status] ?? "The vault request failed. Your secret was not displayed.");
  }
  if (response.status === 204) return undefined;
  return response.json();
}

export async function fetchVaultStatus(connection: CoreConnection): Promise<VaultStatus> {
  return vaultStatusSchema.parse(await privateVaultRequest(connection, ""));
}
export async function fetchVaultKeys(connection: CoreConnection): Promise<VaultKeyList> {
  return vaultKeyListSchema.parse(await privateVaultRequest(connection, "/keys"));
}
export async function setupVault(connection: CoreConnection, password: string): Promise<VaultStatus> {
  return vaultStatusSchema.parse(await privateVaultRequest(connection, "/setup", "POST", { password }));
}
export async function unlockVault(connection: CoreConnection, password: string, epoch: number): Promise<VaultStatus> {
  return vaultStatusSchema.parse(await privateVaultRequest(connection, "/unlock", "POST", { method: "password", password, epoch }));
}
export async function unlockVaultWithIdentity(connection: CoreConnection, identity: string, epoch: number): Promise<VaultStatus> {
  return vaultStatusSchema.parse(await privateVaultRequest(connection, "/unlock", "POST", { method: "identity", identity, epoch }));
}
export async function setVaultAutoLock(connection: CoreConnection, autoLock: VaultAutoLock, status: VaultStatus): Promise<VaultStatus> {
  return vaultStatusSchema.parse(await privateVaultRequest(connection, "/auto-lock", "POST", {
    autoLock, expectedRevision: status.revision, epoch: status.epoch,
  }));
}
export async function lockVault(connection: CoreConnection): Promise<VaultStatus> {
  return vaultStatusSchema.parse(await privateVaultRequest(connection, "/lock", "POST", {}));
}
export async function createVaultKey(connection: CoreConnection, input: { key: string; value: string; description?: string; hints?: string[]; hosts?: string[]; expectedRevision: number }): Promise<VaultEntryMetadata> {
  return vaultEntryMetadataSchema.parse(await privateVaultRequest(connection, "/keys", "POST", input));
}
export async function replaceVaultKey(connection: CoreConnection, id: string, input: { value: string; expectedRevision: number }): Promise<VaultEntryMetadata> {
  return vaultEntryMetadataSchema.parse(await privateVaultRequest(connection, `/keys/${encodeURIComponent(id)}`, "PUT", input));
}
export async function removeVaultKey(connection: CoreConnection, id: string, expectedRevision: number): Promise<void> {
  await privateVaultRequest(connection, `/keys/${encodeURIComponent(id)}`, "DELETE", { expectedRevision });
}
export async function updateVaultKeyMetadata(connection: CoreConnection, id: string, input: { description: string; hints: string[]; hosts?: string[]; expectedRevision: number }): Promise<VaultEntryMetadata> {
  return vaultEntryMetadataSchema.parse(await privateVaultRequest(connection, `/keys/${encodeURIComponent(id)}/metadata`, "PUT", input));
}
export async function revokeVaultKeyUses(connection: CoreConnection, id: string, expectedRevision: number): Promise<void> {
  await privateVaultRequest(connection, `/keys/${encodeURIComponent(id)}/uses`, "DELETE", { expectedRevision });
}
export async function prepareVaultHardware(connection: CoreConnection, password: string, expectedEpoch: number) {
  return vaultHardwarePreparationSchema.parse(await privateVaultRequest(connection, "/hardware/prepare", "POST", { password, expectedEpoch }));
}
export async function finishVaultHardware(connection: CoreConnection, input: { enrollmentId: string; capsule: string; credentialId?: string; expectedEpoch: number }): Promise<VaultStatus> {
  return vaultStatusSchema.parse(await privateVaultRequest(connection, "/hardware/finish", "POST", input));
}
export async function fetchVaultHardwareCapsule(connection: CoreConnection) {
  return vaultHardwareCapsuleSchema.parse(await privateVaultRequest(connection, "/hardware/capsule"));
}

/** Private values must not be kept in a Query mutation cache or restored as drafts. */
export function canEnterVaultSecrets(environment: object = globalThis): boolean {
  if (!("location" in environment)) return true;
  const page = environment.location;
  if (typeof page !== "object" || page === null || !("protocol" in page) || !("hostname" in page)) return false;
  if (page.protocol === "https:" || page.protocol === "file:") return true;
  return page.protocol === "http:" && typeof page.hostname === "string" && ["localhost", "127.0.0.1", "[::1]"].includes(page.hostname);
}

/** This bypasses model-facing interaction/mutation caches; the response contains metadata only. */
export async function submitVaultInput(connection: CoreConnection, interactionId: string, input: { value: string; expectedRevision: number }): Promise<VaultEntryMetadata> {
  return vaultEntryMetadataSchema.parse(await privateVaultRequest(connection, `/requests/${encodeURIComponent(interactionId)}`, "POST", input));
}
