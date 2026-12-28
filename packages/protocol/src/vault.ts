import { z } from "zod";

const forbiddenSegments = new Set(["__proto__", "prototype", "constructor"]);
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*$/u;
export const vaultKeySchema = z.string().min(1).max(160).regex(keyPattern)
  .refine((key) => key.split(".").every((part) => !forbiddenSegments.has(part)), "Choose a different key name.");

/** A credential token, not a template language. Never apply this to ordinary text. */
export function parseVaultReference(value: string): string | undefined {
  if (!value.startsWith("{{") || !value.endsWith("}}")) return undefined;
  const key = value.slice(2, -2);
  const parsed = vaultKeySchema.safeParse(key);
  return parsed.success ? parsed.data : undefined;
}

export function vaultReference(key: string): string {
  return `{{${vaultKeySchema.parse(key)}}}`;
}

export const vaultReferenceSchema = z.string().max(164)
  .refine((value) => parseVaultReference(value) !== undefined, "Choose a vault key, such as {{cohere.api_key}}.");

/** Canonical exact private-consumer destination; never a URL template or origin grant. */
export function canonicalCredentialEndpoint(value: string): string | undefined {
  if (value.length === 0 || value.length > 1000 || !/^https:\/\/[^/@\\]+(?:\/|$)/iu.test(value) || /[\u0000-\u0020\u007f\\]/u.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || value.includes("?") || value.includes("#") || url.href.length > 1000) return undefined;
    return url.href;
  } catch { return undefined; }
}

export const credentialEndpointSchema = z.string().max(1000).refine(
  (value) => canonicalCredentialEndpoint(value) !== undefined,
  "Credential destinations require HTTPS without credentials, query or fragment.",
);

export const credentialConsumerContextSchema = z.object({
  consumer: z.string().min(1).max(300),
  endpoint: credentialEndpointSchema.refine(value => canonicalCredentialEndpoint(value) === value, "Use a canonical HTTPS destination."),
}).strict();
export type CredentialConsumerContext = z.infer<typeof credentialConsumerContextSchema>;

export const vaultAutoLockSchema = z.enum(["5m", "30m", "1h", "8h", "restart"]);
export type VaultAutoLock = z.infer<typeof vaultAutoLockSchema>;
export const vaultLockPolicySchema = z.object({
  autoLock: vaultAutoLockSchema, expectedRevision: z.number().int().nonnegative(), epoch: z.number().int().nonnegative(),
}).strict();
export const vaultStatusSchema = z.object({
  state: z.enum(["not-configured", "locked", "unlocked"]),
  vaultId: z.string().uuid().optional(),
  revision: z.number().int().nonnegative(),
  epoch: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative().optional(),
  hardwareEnrolled: z.boolean(),
  autoLock: vaultAutoLockSchema.optional(),
  activeServices: z.number().int().nonnegative().optional(),
}).strict();
export type VaultStatus = z.infer<typeof vaultStatusSchema>;

export const vaultDescriptionSchema = z.string().max(2000);
export const vaultKeyHintsSchema = z.array(vaultKeySchema).max(100);

const hostLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const hostPattern = new RegExp(`^(?:\\*\\.)?${hostLabel}(?:\\.${hostLabel})+$`, "u");
/** A host name a key may be sent to over HTTPS, like `api.example.com`, or `*.example.com` for its
 * subdomains (not `example.com` itself). Lower case; no scheme, port, path or regex. */
export const vaultKeyHostSchema = z.string().min(3).max(253).regex(hostPattern, "Use a host name like api.example.com or *.example.com.")
  .refine((host) => !/\.[0-9]+$/u.test(host), "Use a host name, not an IP address.");
export const vaultKeyHostsSchema = z.array(vaultKeyHostSchema).max(32);
/** Where Core puts a plugin's key, fixed by the plugin's manifest (never chosen per request).
 * Default: `Authorization: Bearer <key>`. */
export const credentialAuthSchema = z.union([
  z.object({ header: z.string().regex(/^[A-Za-z0-9-]{1,100}$/u), prefix: z.string().max(64).regex(/^[\x20-\x7e]*$/u).optional() }).strict(),
  z.object({ query: z.string().regex(/^[A-Za-z0-9_.~-]{1,100}$/u) }).strict(),
]);
export type CredentialAuth = z.infer<typeof credentialAuthSchema>;
export const DEFAULT_CREDENTIAL_AUTH: CredentialAuth = Object.freeze({ header: "Authorization", prefix: "Bearer " });
/** Normalise typed input ("https://API.example.com/v1" -> "api.example.com"); undefined if not a host. */
export function normalizeVaultKeyHost(value: string): string | undefined {
  let text = value.trim().toLowerCase();
  if (!text) return undefined;
  if (/^https:\/\//u.test(text)) { try { const url = new URL(text); if (url.port || url.username || url.password) return undefined; text = url.hostname; } catch { return undefined; } }
  text = text.replace(/\.$/u, "");
  return vaultKeyHostSchema.safeParse(text).success ? text : undefined;
}
/** True when `hostname` is one of `hosts` (a `*.` entry covers subdomains only). */
export function vaultKeyHostAllowed(hosts: readonly string[], hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/u, "");
  return hosts.some((entry) => entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host.length > entry.length - 1 : host === entry);
}

/** Suggestions only: a compatibility tag never grants credential access. */
export function matchesVaultKeyHints(entry: { key: string; hints?: readonly string[] }, keyHints?: readonly string[]): boolean {
  return keyHints === undefined || keyHints.includes("*")
    || keyHints.some((hint) => hint === entry.key || entry.hints?.includes(hint));
}

export const vaultKeySelectionSchema = z.object({
  reference: vaultReferenceSchema, entryId: z.string().uuid(), revision: z.number().int().nonnegative(),
}).strict();
export type VaultKeySelection = z.infer<typeof vaultKeySelectionSchema>;
/** Settings approval also pins the source/destination context that the human actually saw. */
export const vaultCredentialApprovalSchema = vaultKeySelectionSchema.extend(credentialConsumerContextSchema.shape);
export type VaultCredentialApproval = z.infer<typeof vaultCredentialApprovalSchema>;

/** The picker approves the exact host set while this Vault session is unlocked. */
export const vaultHostApprovalSchema = z.object({
  hosts: vaultKeyHostsSchema.min(1), vaultId: z.uuid(), epoch: z.number().int().nonnegative(),
}).strict();
export type VaultHostApproval = z.infer<typeof vaultHostApprovalSchema>;

export const credentialSelectionDetailsSchema = z.object({
  pluginId: z.string().min(1).max(300), field: z.string().min(1).max(300), title: z.string().min(1).max(300),
  destination: credentialEndpointSchema.refine((value) => canonicalCredentialEndpoint(value) === value, "Use a canonical HTTPS destination."),
  keyHints: z.array(z.union([vaultKeySchema, z.literal("*")])).max(1000),
  purpose: z.string().min(1).max(2000).optional(), reference: vaultReferenceSchema.optional(),
  // Only a current host-generated request can offer changes to a key's allowed hosts.
  access: z.object({ hosts: vaultKeyHostsSchema.min(1), auth: credentialAuthSchema }).strict().optional(),
}).strict();
export type CredentialSelectionDetails = z.infer<typeof credentialSelectionDetailsSchema>;

export const vaultEntryMetadataSchema = z.object({
  id: z.string().uuid(),
  key: vaultKeySchema,
  description: vaultDescriptionSchema.default(""),
  hints: vaultKeyHintsSchema.default([]),
  /** Hosts this key may be sent to by plugins. Empty: no plugin request can use it yet. */
  hosts: vaultKeyHostsSchema.default([]),
  updatedAt: z.number().int().nonnegative(),
  usedBy: z.array(z.string().min(1).max(2048)).max(1000),
}).strict();
export type VaultEntryMetadata = z.infer<typeof vaultEntryMetadataSchema>;

export const vaultKeyListSchema = z.object({
  revision: z.number().int().nonnegative(),
  entries: z.array(vaultEntryMetadataSchema).max(1000),
}).strict();
export type VaultKeyList = z.infer<typeof vaultKeyListSchema>;

// These inputs belong only to private authenticated host HTTP, never model tool arguments.
const password = z.string().min(12).max(1024);
const secret = z.string().min(1).max(32768);
const revision = z.number().int().nonnegative();
export const vaultSetupSchema = z.object({ password }).strict();
export const vaultUnlockSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("password"), password: z.string().min(1).max(1024), epoch: revision }).strict(),
  z.object({ method: z.literal("identity"), identity: z.string().min(1).max(512), epoch: revision }).strict(),
]);
export const vaultCreateSchema = z.object({ key: vaultKeySchema, value: secret, description: vaultDescriptionSchema.optional(), hints: vaultKeyHintsSchema.optional(), hosts: vaultKeyHostsSchema.optional(), expectedRevision: revision }).strict();
export const vaultUpdateMetadataSchema = z.object({ description: vaultDescriptionSchema, hints: vaultKeyHintsSchema, hosts: vaultKeyHostsSchema.optional(), expectedRevision: revision }).strict();
export const vaultReplaceSchema = z.object({ value: secret, expectedRevision: revision }).strict();
export const vaultRevisionSchema = z.object({ expectedRevision: revision }).strict();
export const vaultBindSchema = z.object({ consumer: z.string().min(1).max(300), reference: vaultReferenceSchema, expectedEntryId: z.string().uuid().optional(), expectedRevision: revision }).strict();
export const vaultHardwarePrepareSchema = z.object({ password: z.string().min(1).max(1024), expectedEpoch: revision }).strict();
export const vaultHardwarePreparationSchema = z.object({ enrollmentId: z.string().uuid(), identity: z.string().min(1).max(512), vaultId: z.string().uuid(), epoch: revision }).strict();
export const vaultHardwareFinishSchema = z.object({ enrollmentId: z.string().uuid(), capsule: z.string().min(1).max(16384), credentialId: z.string().max(2048).optional(), expectedEpoch: revision }).strict();
export const vaultHardwareCapsuleSchema = z.object({ capsule: z.string().min(1).max(16384), vaultId: z.string().uuid(), epoch: revision }).strict();
