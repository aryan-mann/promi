/** Selection DATA validation only. No grants, source translation, fallback or writes. */
import { z } from "zod";
import { privateCredentialReferencesSchema, productConfigSchema } from "@promi/protocol";
const entry = z.object({ schemaVersion: z.number().int().positive(), revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1), value: z.unknown() }).strict();
const v4 = z.object({ version: z.literal(4), configs: z.record(z.string().min(1).max(160), entry) }).strict();
export function nativeVaultSelectionData(bytes: Buffer | undefined): string | undefined {
  if (bytes === undefined) return undefined;
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (text.startsWith("\uFEFF") || !Buffer.from(text).equals(bytes)) throw new Error("Private selection DATA invalid");
  const raw: unknown = JSON.parse(text);
  if (raw !== null && typeof raw === "object" && "version" in raw && raw.version === 4) {
    const selected = v4.parse(raw).configs["core.private_credentials"];
    if (selected === undefined) return undefined;
    if (selected.schemaVersion !== 1) throw new Error("Private selection DATA invalid");
    privateCredentialReferencesSchema.parse(selected.value);
    // Compare original entry/revision/value, not parsed defaults or filtered references.
    return JSON.stringify(selected);
  }
  const sandbox = productConfigSchema.shape.sandbox, plugins = productConfigSchema.shape.plugins;
  z.union([
    z.object({ version: z.literal(1), sandbox }).strict(),
    z.object({ version: z.literal(2), sandbox, plugins }).strict(),
    z.object({ version: z.literal(3), sandbox, plugins, timezone: productConfigSchema.shape.timezone, models: productConfigSchema.shape.models }).strict(),
  ]).parse(raw);
  return undefined;
}
