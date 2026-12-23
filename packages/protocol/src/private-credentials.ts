import { z } from "zod";

import { canonicalCredentialEndpoint, credentialConsumerContextSchema, vaultKeySchema, vaultKeySelectionSchema, vaultReferenceSchema } from "./vault.js";

/** Preset and suggestion only. Selection always requires a separate, exact destination grant. */
export const HUGGING_FACE_KEY = "huggingface.api_key";

/** Host-defined model/MCP/voice slots only. These identifiers and references convey no authority. */
export const privateCredentialSlotIdSchema = z.string().min(1).max(240)
  .regex(/^(?:model|mcp|voice):[a-z0-9][a-z0-9._:-]*$/u)
  .refine((value) => value.split(/[.:]/u).every((part) =>
    !["__proto__", "prototype", "constructor"].includes(part)), "Invalid credential slot.");

export const privateCredentialReferencesSchema = z.object({
  references: z.record(privateCredentialSlotIdSchema, vaultReferenceSchema)
    .refine((entries) => Object.keys(entries).length <= 1000, "Too many credential selections."),
}).strict();
export type PrivateCredentialReferences = z.infer<typeof privateCredentialReferencesSchema>;

export const privateCredentialReferencesSnapshotSchema = privateCredentialReferencesSchema.extend({
  revision: z.number().int().nonnegative(),
});
export type PrivateCredentialReferencesSnapshot = z.infer<typeof privateCredentialReferencesSnapshotSchema>;

/** Exact static protocol query only; never credential/query interpolation or an origin grant. */
export function canonicalPrivateCredentialEndpoint(value: string): string | undefined {
  if (value.length > 1000) return undefined;
  const query = value.indexOf("?");
  if (query < 0) return canonicalCredentialEndpoint(value);
  if (value.slice(query) !== "?beta=true") return undefined;
  const base = value.slice(0, query);
  const canonical = canonicalCredentialEndpoint(base);
  return canonical === base ? `${canonical}?beta=true` : undefined;
}
const privateContextSchema = credentialConsumerContextSchema.extend({
  endpoint: z.string().max(1000).refine(value => canonicalPrivateCredentialEndpoint(value) === value, "Choose one exact HTTPS protocol destination."),
});
const methodSchema = z.enum(["GET", "POST", "DELETE"]);
export const privateCredentialTargetSchema = privateContextSchema.extend({
  header: z.string().min(1).max(120), prefix: z.string().max(200),
  methods: z.array(methodSchema).min(1).max(3).refine(value => new Set(value).size === value.length),
}).strict();
export type PrivateCredentialTarget = z.infer<typeof privateCredentialTargetSchema>;

/** Display metadata only. The consumer hash pins all host-derived authorization details. */
export const privateCredentialSlotStateSchema = z.object({
  slot: privateCredentialSlotIdSchema,
  context: z.string().regex(/^[a-f0-9]{64}$/u),
  title: z.string().min(1).max(300), source: z.string().min(1).max(2000),
  reference: vaultReferenceSchema.optional(),
  configRevision: z.number().int().nonnegative().nullable(),
  status: z.enum(["unselected", "ready", "locked", "approval-required", "not-configured", "unsupported", "unavailable"]),
  /** A held MCP change needs a new explicit human recovery request, never automatic retry. */
  requiresRecovery: z.literal(true).optional(),
  keyHints: z.array(z.union([vaultKeySchema, z.literal("*")])).max(100),
  targets: z.array(privateCredentialTargetSchema).max(100),
}).strict();
export type PrivateCredentialSlotState = z.infer<typeof privateCredentialSlotStateSchema>;

/** Human approval pins the complete displayed target set plus Vault UUID and both revisions. */
export const privateCredentialSelectionUpdateSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("select"), expectedConfigRevision: z.number().int().nonnegative(),
    recoverBlocked: z.literal(true).optional(),
    context: z.string().regex(/^[a-f0-9]{64}$/u),
    selection: vaultKeySelectionSchema,
    targets: z.array(privateContextSchema).min(1).max(100),
  }).strict(),
  z.object({
    action: z.literal("legacy"), expectedConfigRevision: z.number().int().nonnegative(),
    recoverBlocked: z.literal(true).optional(),
    context: z.string().regex(/^[a-f0-9]{64}$/u),
  }).strict(),
]);
export type PrivateCredentialSelectionUpdate = z.infer<typeof privateCredentialSelectionUpdateSchema>;
