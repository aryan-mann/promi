import { z } from "zod";
import type { PluginConfigurationSchema } from "./core.js";
import { DEFAULT_CREDENTIAL_AUTH, canonicalCredentialEndpoint, credentialEndpointSchema, vaultKeySchema, type CredentialAuth } from "./vault.js";

/** Selection hints, never authority or provider inference from an opaque reference. */
export const credentialKeyHintsSchema = z.array(z.union([z.literal("*"), vaultKeySchema])).max(1000);
const targetMetadata = { keyHints: credentialKeyHintsSchema.optional() };
export const credentialTargetSchema = z.union([
  z.object({ endpoint: credentialEndpointSchema, ...targetMetadata }).strict(),
  z.object({ endpointSetting: z.string().min(1).max(120), ...targetMetadata }).strict(),
]);
export const credentialTargetsSchema = z.object({
  setting: z.string().min(1).max(120),
  cases: z.record(z.string().min(1).max(1000), credentialTargetSchema)
    .refine((cases) => Object.keys(cases).length > 0 && Object.keys(cases).length <= 100),
}).strict();
export type CredentialTargets = z.infer<typeof credentialTargetsSchema>;

/** Resolve the declared destination from validated configuration, not from a requested key name. */
export function resolveCredentialField(
  schema: PluginConfigurationSchema,
  configuration: Readonly<Record<string, string | number | boolean>>,
  field: string,
): { endpoint?: string; keyHints: readonly string[]; hosts: readonly string[]; auth: CredentialAuth } | undefined {
  const property = schema.properties[field];
  if (property?.type !== "string" || property.format !== "secret-ref") return undefined;
  let hints = property.keyHints ?? ["*"];
  const settingValue = (name: string): string | number | boolean | undefined => configuration[name] ?? schema.properties[name]?.default;
  let raw: string | number | boolean | undefined;
  if (property.credentialTargets) {
    const targets = property.credentialTargets;
    const selected = settingValue(targets.setting);
    const target = typeof selected === "string" && Object.hasOwn(targets.cases, selected) ? targets.cases[selected] : undefined;
    if (!target) return { keyHints: hints, hosts: [], auth: property.credentialAuth ?? DEFAULT_CREDENTIAL_AUTH };
    hints = target.keyHints ?? hints;
    raw = "endpoint" in target ? target.endpoint : settingValue(target.endpointSetting);
  } else {
    raw = property.credentialEndpoint ?? (property.credentialEndpointSetting ? settingValue(property.credentialEndpointSetting) : undefined);
  }
  const endpoint = typeof raw === "string" ? canonicalCredentialEndpoint(raw) : undefined;
  // The hosts the plugin needs the key for: the destination's host plus any declared extras.
  const hosts = endpoint ? [...new Set([new URL(endpoint).hostname, ...(property.credentialHosts ?? [])])] : [];
  return { ...(endpoint ? { endpoint } : {}), keyHints: hints, hosts, auth: property.credentialAuth ?? DEFAULT_CREDENTIAL_AUTH };
}
