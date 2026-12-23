import { z } from "zod";
import { privateCredentialSelectionUpdateSchema, privateCredentialSlotStateSchema } from "../private-credentials.js";
import { vaultReferenceSchema } from "../vault.js";

export const modelIdSchema = z.string().min(1).max(400);
export const modelThinkingLevelSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export const modelProviderOAuthStateSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("starting"),
      message: z.string().min(1).max(500).optional(),
    })
    .strict(),
  z
    .object({
      status: z.literal("awaiting_user"),
      authorizationUrl: z.url(),
      instructions: z.string().min(1).max(1_000).optional(),
      userCode: z.string().min(1).max(200).optional(),
      acceptsCode: z.boolean(),
    })
    .strict(),
  z
    .object({
      status: z.literal("failed"),
      message: z.string().min(1).max(1_000),
    })
    .strict(),
]);
export type ModelProviderOAuthState = z.infer<typeof modelProviderOAuthStateSchema>;

export const modelProviderOAuthResponseSchema = z
  .object({ code: z.string().trim().min(1).max(8_192) })
  .strict();
export type ModelProviderOAuthResponse = z.infer<typeof modelProviderOAuthResponseSchema>;

export const modelCatalogRefreshRequestSchema = z
  .object({ provider: z.string().min(1).max(120).optional() })
  .strict();
export type ModelCatalogRefreshRequest = z.infer<typeof modelCatalogRefreshRequestSchema>;

export const modelCatalogRefreshResultSchema = z.object({
  aborted: z.boolean(),
  providers: z.array(z.object({
    id: z.string().min(1).max(120),
    name: z.string().min(1).max(120),
    status: z.enum(["refreshed", "failed", "skipped"]),
    message: z.string().min(1).max(300).optional(),
  }).strict()),
}).strict();
export type ModelCatalogRefreshResult = z.infer<typeof modelCatalogRefreshResultSchema>;

export const modelProviderSelectionRequestSchema = z
  .object({ modelId: modelIdSchema })
  .strict();
export type ModelProviderSelectionRequest = z.infer<typeof modelProviderSelectionRequestSchema>;

export const modelProviderStateSchema = z
  .object({
    id: z.string().min(1).max(120),
    name: z.string().min(1).max(120),
    enabled: z.boolean(),
    configured: z.boolean(),
    selectedModelId: modelIdSchema.optional(),
    credentialSource: z.string().min(1).max(120).optional(),
    privateCredential: privateCredentialSlotStateSchema.optional(),
    supportsApiKey: z.boolean(),
    supportsOAuth: z.boolean().optional(),
    usesOAuth: z.boolean().optional(),
    oauthNotice: z.string().min(1).max(1000).optional(),
    oauth: modelProviderOAuthStateSchema.optional(),
    pluginId: z.string().min(1).max(120).optional(),
    models: z.array(
      z
        .object({
          id: modelIdSchema,
          name: z.string().min(1).max(300),
          enabled: z.boolean(),
          available: z.boolean(),
          reasoning: z.boolean(),
          supportedThinkingLevels: z.array(modelThinkingLevelSchema).min(1).optional(),
          contextWindow: z.number().int().positive(),
        })
        .strict(),
    ),
  })
  .strict();
export type ModelProviderState = z.infer<typeof modelProviderStateSchema>;

export const modelProviderUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    apiKey: z.string().trim().min(1).max(8_192)
      .refine(value => !vaultReferenceSchema.safeParse(value).success, "Select this reference in the Vault credential field instead of entering it as a literal API key.")
      .optional(),
    privateCredential: privateCredentialSelectionUpdateSchema.optional(),
    oauth: z.literal(true).optional(),
    removeCredential: z.literal(true).optional(),
    models: z.record(modelIdSchema, z.boolean()).optional(),
  })
  .strict()
  .refine(
    (update) =>
      update.enabled !== undefined ||
      update.apiKey !== undefined ||
      update.privateCredential !== undefined ||
      update.oauth === true ||
      update.removeCredential === true ||
      Object.keys(update.models ?? {}).length > 0,
    "At least one model provider field is required",
  )
  .refine(
    (update) => !(update.apiKey !== undefined && update.removeCredential),
    "A credential cannot be added and removed together",
  )
  .refine(update => update.privateCredential === undefined || (update.apiKey === undefined && !update.oauth && !update.removeCredential),
    "Choose one credential mode at a time.")
  .refine(update => !update.privateCredential?.recoverBlocked, "Connection recovery is available only for an MCP connection credential.");
export type ModelProviderUpdate = z.infer<typeof modelProviderUpdateSchema>;
