import { z } from "zod";
import { EMPTY_TOOL_POLICY_STATE, securitySettingsState, securitySettingsStateSchema } from "../tool-policies.js";
import {
  conversationMarkerSchema,
  deferredWaitSummarySchema,
  extensionUiNotificationSchema,
  extensionUiStatusSchema,
  extensionUiWidgetSchema,
  interruptibleOperationSchema,
  sessionContextUsageSchema,
  transientNoticeSchema,
} from "./activity.js";
import { automationRunSchema, automationSchema } from "./automations.js";
import { canvasPresentationSchema } from "./canvas.js";
import { chatMetadataSchema } from "./chats.js";
import { productConfigStateSchema } from "./config.js";
import { filesystemAccessSchema } from "./filesystem.js";
import { appInteractionSchema } from "./interactions.js";
import { modelProviderStateSchema } from "./models.js";
import { pluginStateSchema } from "./plugins.js";
import { projectSchema, projectThreadSchema } from "./projects.js";
import { skillStateSchema } from "./skills.js";
import { chatTagDefinitionSchema } from "./tags.js";

export const diagnosticSchema = z.object({
  level: z.enum(["info", "warning", "error"]),
  source: z.string(),
  message: z.string(),
  /** When the core recorded it; clients use this to show each problem once. */
  at: z.number().int().nonnegative().optional(),
});
export type Diagnostic = z.infer<typeof diagnosticSchema>;

export const coreStateSectionSchema = z.enum([
  "bootstrap",
  "chats",
  "settings",
  "models",
  "activity",
  "automations",
]);
export type CoreStateSection = z.infer<typeof coreStateSectionSchema>;

/** A hand-editable settings file Promi will neither use nor overwrite until it is fixed or reset. */
export const unreadableSettingsFileSchema = z
  .object({
    file: z.enum(["config", "trusted-directories"]),
    path: z.string().min(1).max(4096),
    message: z.string().max(1000),
  })
  .strict();
export type UnreadableSettingsFile = z.infer<typeof unreadableSettingsFileSchema>;

export const coreBootstrapStateSchema = z
  .object({
    profileRoot: z.string(),
    /** The permanent Main Chat, opened as Ask Promi. */
    mainChat: z.object({ sessionId: z.string() }).strict(),
    diagnostics: z.array(diagnosticSchema),
    unreadableSettingsFiles: z.array(unreadableSettingsFileSchema).max(2).default([]),
    projects: z.array(projectSchema).default([]),
    projectThreads: z.array(projectThreadSchema).default([]),
  })
  .strict();
export type CoreBootstrapState = z.infer<typeof coreBootstrapStateSchema>;

export const coreChatStateSchema = z
  .object({
    tags: z.array(chatTagDefinitionSchema).default([]),
    chats: z.array(chatMetadataSchema).default([]),
    workingSessionIds: z.array(z.string().min(1).max(256)).default([]),
  })
  .strict();
export type CoreChatState = z.infer<typeof coreChatStateSchema>;

export const coreSettingsStateSchema = z
  .object({
    filesystem: filesystemAccessSchema,
    config: productConfigStateSchema,
    plugins: z.array(pluginStateSchema).default([]),
    connections: z.array(z.object({
      name: z.string(), status: z.enum(["connected", "not-connected", "blocked", "disabled", "failed", "needs-auth"]),
      /** The plugin that brings this server; the user turns it on or off in Settings. */
      plugin: z.string().min(1).max(200).optional(),
      /** Settings can turn it on or off; turning it on approves its exact definition. */
      switchable: z.boolean().optional(),
      /** Why a failed connection failed, in plain words. */
      error: z.string().max(300).optional(),
      signIn: z.enum(["available", "pending", "failed"]).optional(),
      revision: z.uuid().optional(),
      pending: z.enum(["connecting", "publishing", "disconnecting"]).optional(),
      retryAt: z.number().nonnegative().optional(),
      oauthSignOut: z.uuid().optional(),
      toolCount: z.number().int().nonnegative(),
    }).strict()).optional(),
    pluginMode: z.literal("disabled").optional(),
    skills: z.array(skillStateSchema).default([]),
    security: securitySettingsStateSchema.default(() => securitySettingsState(EMPTY_TOOL_POLICY_STATE)),
  })
  .strict();
export type CoreSettingsState = z.infer<typeof coreSettingsStateSchema>;

export const coreModelStateSchema = z
  .object({
    modelProviders: z.array(modelProviderStateSchema).default([]),
  })
  .strict();
export type CoreModelState = z.infer<typeof coreModelStateSchema>;

export const coreActivityStateSchema = z
  .object({
    interactions: z.array(appInteractionSchema).default([]),
    extensionUi: z
      .object({
        notifications: z.array(extensionUiNotificationSchema).default([]),
        statuses: z.array(extensionUiStatusSchema).default([]),
        widgets: z.array(extensionUiWidgetSchema).default([]),
      })
      .default({ notifications: [], statuses: [], widgets: [] }),
    operations: z.array(interruptibleOperationSchema).default([]),
    deferredWaits: z
      .record(z.string().min(1).max(256), deferredWaitSummarySchema)
      .default({}),
    contextUsage: z.record(z.string().min(1).max(256), sessionContextUsageSchema).default({}),
    /** Committed total inference usage, including native after-run maintenance.
     * Not model context occupancy; never sum it again into pi.usage. */
    inferenceUsage: z.record(z.string().min(1).max(256), z.object({
      tokens: z.number().finite().nonnegative(),
      costUsd: z.number().finite().nonnegative(),
    }).strict()).default({}),
    conversationMarkers: z
      .record(z.string().min(1).max(256), z.array(conversationMarkerSchema))
      .default({}),
    notices: z.array(transientNoticeSchema).default([]),
    canvasPresentations: z.array(canvasPresentationSchema).max(100).default([]),
  })
  .strict();
export type CoreActivityState = z.infer<typeof coreActivityStateSchema>;

export const coreAutomationStateSchema = z
  .object({
    automations: z.array(automationSchema).max(500).default([]),
    runs: z.array(automationRunSchema).max(500).default([]),
  })
  .strict();
export type CoreAutomationState = z.infer<typeof coreAutomationStateSchema>;

/**
 * Version of Promi's app contract: its HTTP resources and operations, state projections and
 * Socket.IO events. Pi's own protocol has a separate handshake. Bump this when a client built
 * against the previous version could misread these or make a wrong change through them, so an
 * open browser or PWA tab from before an upgrade is told to reload instead.
 */
export const PROMI_APP_CONTRACT_VERSION = 11; // Strict Vault status now includes auto-lock policy and active service count.
/** Sent by the core on every state socket connection. */
export const appContractSchema = z.object({ version: z.number().int().positive() }).strict();
export type AppContract = z.infer<typeof appContractSchema>;
/** HTTP 409 body for a change requested by a client built for another contract version. */
export const refreshRequiredSchema = z
  .object({
    error: z.string(),
    code: z.literal("refresh_required"),
    contract: z.number().int().positive(),
  })
  .strict();
export type RefreshRequired = z.infer<typeof refreshRequiredSchema>;

const revision = z.number().int().nonnegative();
export const coreStateRevisionsSchema = z.record(coreStateSectionSchema, revision);
export type CoreStateRevisions = z.infer<typeof coreStateRevisionsSchema>;

export const coreStateInvalidationSchema = z.strictObject({ section: coreStateSectionSchema, revision });
export type CoreStateInvalidation = z.infer<typeof coreStateInvalidationSchema>;

function envelope<Section extends CoreStateSection, State extends z.ZodType>(section: Section, state: State) {
  return z.strictObject({ section: z.literal(section), revision, state });
}

export const coreStateEnvelopeSchema = z.discriminatedUnion("section", [
  envelope("bootstrap", coreBootstrapStateSchema),
  envelope("chats", coreChatStateSchema),
  envelope("settings", coreSettingsStateSchema),
  envelope("models", coreModelStateSchema),
  envelope("activity", coreActivityStateSchema),
  envelope("automations", coreAutomationStateSchema),
]);
export type CoreStateEnvelope = z.infer<typeof coreStateEnvelopeSchema>;

export const coreAppStateSchema = z
  .object({
    ...coreBootstrapStateSchema.shape,
    ...coreChatStateSchema.shape,
    ...coreSettingsStateSchema.shape,
    ...coreModelStateSchema.shape,
    ...coreActivityStateSchema.shape,
    ...coreAutomationStateSchema.shape,
  })
  .strict();
export type CoreAppState = z.infer<typeof coreAppStateSchema>;

export const coreConnectionSchema = z.object({
  generation: z.uuid().optional(),
  serverId: z.uuid(),
  httpOrigin: z.string().url(),
  webSocketUrl: z.string().url(),
  token: z.string().min(32),
});
export type CoreConnection = z.infer<typeof coreConnectionSchema>;

export const CORE_CONNECTION_CHANNEL = "core:connection";
