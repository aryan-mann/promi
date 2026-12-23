/** Frozen TEST ONLY oracle: verbatim v54 store envelope schema and text wrapper.
 * Do not make this import the replacement parser or derive its limits/regex from it.
 * Zod dependency changes require deliberate differential review, not oracle updates.
 */
import { z } from "zod";
import { VaultError } from "../../src/core/vault/errors.js";
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
const uuid = z.string().uuid();
const hardwareInput = z.string().min(1).max(16384);
const capsule = z.string().min(1).max(12 * 1024 * 1024);
export const originalEnvelopeSchema = z.object({
  version: z.literal(1), vaultId: uuid, revision: integer, epoch: integer,
  keyCapsule: z.string().min(1).max(16384), dataCapsule: capsule,
  hardwareCapsule: hardwareInput.optional(),
}).strict();
function json(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new VaultError("CORRUPT"); }
}
export function originalVaultEnvelope(text: string) {
  const value = json(text);
  if (typeof value === "object" && value !== null && "version" in value && value.version !== 1) {
    throw new VaultError("UNSUPPORTED_VERSION");
  }
  const parsed = originalEnvelopeSchema.safeParse(value);
  if (!parsed.success) throw new VaultError("CORRUPT");
  return parsed.data;
}
