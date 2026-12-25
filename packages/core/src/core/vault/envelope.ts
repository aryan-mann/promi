/** Maintained public ciphertext-envelope contract. No protocol, codec or store imports.
 * The encrypted payload/key-capsule schemas remain private to CredentialVault.
 */
import { VaultError } from "./errors.js";

export interface VaultEnvelope {
  version: 1;
  vaultId: string;
  revision: number;
  epoch: number;
  keyCapsule: string;
  dataCapsule: string;
  hardwareCapsule?: string | undefined;
  // Opaque random IDs only; service names, addresses and keys are private.
  oauthCapsules?: Record<string, string>;
}

// Matches the original z.string().uuid() contract (Zod 4.6.7), including nil/max,
// mixed case, versions 1..8 and its JS `$` end-anchor behavior. Do not normalize IDs.
const uuid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
const fields = new Set(["version", "vaultId", "revision", "epoch", "keyCapsule", "dataCapsule", "hardwareCapsule", "oauthCapsules"]);
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER - 1;
}
function capsule(value: unknown, maximum: number): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.length <= maximum) return true;
  if (value.length > maximum * 2) return false;
  // The installed Zod contract measures Unicode code points, including lone surrogates.
  // Count only an overflow; ordinary ASCII age armor keeps the constant-time length path.
  let points = 0;
  for (const _point of value) if (++points > maximum) return false;
  return true;
}

/** Full value validation for both publication and disk reads. The caller selects the
 * existing sanitized failure code at the publication boundary, not a weaker schema.
 * Like the old strict object schema: inherited enumerable extras reject, symbols and
 * nonenumerable extras are ignored, and an explicitly present optional undefined stays.
 */
export function parseVaultEnvelopeValue(
  value: unknown, failure: "CORRUPT" | "LIMIT_EXCEEDED" | "IO" = "CORRUPT",
): VaultEnvelope {
  if (!object(value)) throw new VaultError(failure);
  const { version, vaultId, revision, epoch, keyCapsule, dataCapsule, hardwareCapsule } = value;
  if (version !== 1 || typeof vaultId !== "string" || !uuid.test(vaultId)
    || !integer(revision) || !integer(epoch)
    || !capsule(keyCapsule, 16384) || !capsule(dataCapsule, 12 * 1024 * 1024)
    || (hardwareCapsule !== undefined && !capsule(hardwareCapsule, 16384))) throw new VaultError(failure);
  for (const key in value) if (!fields.has(key)) throw new VaultError(failure);
  const oauthCapsules: Record<string, string> = {};
  if (value.oauthCapsules !== undefined) {
    if (!object(value.oauthCapsules) || Object.keys(value.oauthCapsules).length > 1000) throw new VaultError(failure);
    for (const [id, encrypted] of Object.entries(value.oauthCapsules)) {
      if (!uuid.test(id) || !capsule(encrypted, 2 * 1024 * 1024)) throw new VaultError(failure);
      oauthCapsules[id] = encrypted;
    }
  }
  return { version, vaultId, revision, epoch, keyCapsule, dataCapsule,
    ...(value.oauthCapsules !== undefined ? { oauthCapsules } : {}),
    ...("hardwareCapsule" in value ? { hardwareCapsule } : {}) };
}

/** Preserve the old envelope(text) version precedence, including arrays with no
 * version (CORRUPT), present null/string/object versions (UNSUPPORTED_VERSION),
 * duplicate JSON keys (last wins), and JSON.parse's number/string semantics.
 */
export function parseVaultEnvelope(text: string): VaultEnvelope {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new VaultError("CORRUPT"); }
  if (typeof value === "object" && value !== null && "version" in value && value.version !== 1) {
    throw new VaultError("UNSUPPORTED_VERSION");
  }
  return parseVaultEnvelopeValue(value);
}
