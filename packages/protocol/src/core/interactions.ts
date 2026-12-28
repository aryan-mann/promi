import { z } from "zod";
import { TOOL_CALL_ID_MAX_LENGTH } from "../transcript.js";
import { credentialSelectionDetailsSchema, vaultHostApprovalSchema, vaultKeySchema, vaultKeySelectionSchema, vaultReferenceSchema } from "../vault.js";

/**
 * A renderer-owned interaction that has parked work in the core until the user responds.
 *
 * Every kind is a concrete protocol contract rather than arbitrary component props. The core
 * controls the choices, the renderer only returns a typed selection, and the waiting domain tool
 * performs its own authorization and side effects after the broker resolves.
 */
export const boundedJsonValueSchema: z.ZodType<unknown> = z.lazy(() => z.union([
  z.null(),
  z.boolean(),
  z.number().finite(),
  z.string().max(10_000),
  z.array(boundedJsonValueSchema).max(100),
  z.record(z.string().max(128), boundedJsonValueSchema),
]));

export const uiQuestionSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[A-Za-z][A-Za-z0-9_-]*$/),
  kind: z.enum(["single", "multi", "text"]),
  question: z.string().min(1).max(1_000),
  header: z.string().min(1).max(256).optional(),
  description: z.string().max(1_000).optional(),
  placeholder: z.string().max(256).optional(),
  options: z.array(z.string().min(1).max(512)).min(1).max(50).optional(),
}).strict().superRefine((question, context) => {
  if ((question.kind === "single" || question.kind === "multi") && !question.options) {
    context.addIssue({ code: "custom", message: "Choice questions require options", path: ["options"] });
  }
  if (question.kind === "text" && question.options) {
    context.addIssue({ code: "custom", message: "Text questions cannot have options", path: ["options"] });
  }
});
export type UiQuestion = z.infer<typeof uiQuestionSchema>;

// Transcript parsing accepts older untitled calls; the model-facing tool schema requires a title.
const uiTitleSchema = z.string().min(1).max(120).regex(/\S/).optional();
const uiInitialHeightSchema = z.number().int().min(80).max(900).optional();
export const uiToolInputSchema = z.union([
  z.object({ kind: z.literal("html"), title: uiTitleSchema, html: z.string().min(1).max(200_000), interactive: z.boolean().optional(), initialHeight: uiInitialHeightSchema }).strict(),
  z.object({ file: z.string().min(1).max(4_000), title: uiTitleSchema, interactive: z.boolean().optional(), initialHeight: uiInitialHeightSchema }).strict(),
  z.object({ kind: z.literal("questions"), title: uiTitleSchema, questions: z.array(uiQuestionSchema).min(1).max(20) }).strict(),
]);
export type UiToolInput = z.infer<typeof uiToolInputSchema>;

/**
 * Character bounds for each tool row in the `/chat debug` dialog. The core truncates longer
 * values to these limits so one long tool description cannot invalidate the whole dialog.
 */
export const DEBUG_TOOL_TEXT_LIMITS = {
  description: 20_000,
  source: 2_000,
  path: 4_000,
} as const;

export const actionCardSchema = z.object({
  id: z.uuid(), kind: z.literal("action_card"), sessionId: z.string().min(1).max(256),
  title: z.string().trim().min(1).max(256), description: z.string().trim().max(1200).optional(),
  buttonLabel: z.string().trim().min(1).max(80), state: z.enum(["ready", "running"]),
  signIn: z.object({ server: z.string().min(1).max(256) }).strict().optional(),
}).strict();
export type ActionCard = z.infer<typeof actionCardSchema>;

export const appInteractionSchema = z.discriminatedUnion("kind", [
  actionCardSchema,
  z.object({
    id: z.uuid(), kind: z.literal("credential_select"), sessionId: z.string().min(1).max(256),
    details: credentialSelectionDetailsSchema,
  }).strict(),
  z.object({
    id: z.uuid(), kind: z.literal("vault_input"), sessionId: z.string().min(1).max(256),
    title: z.string().min(1).max(256), key: vaultKeySchema,
    purpose: z.string().max(300).optional(), operation: z.enum(["save", "replace"]),
  }).strict(),
  z.object({
    id: z.uuid(),
    kind: z.literal("select"),
    sessionId: z.string().min(1).max(256),
    title: z.string().min(1).max(2_000),
    options: z.array(z.string().max(2_000)).min(1).max(500),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal("confirm"),
    lifecycle: z.object({ action: z.enum(["rebuild", "restart", "rollback", "cancel"]) }).strict().optional(),
    sessionId: z.string().min(1).max(256),
    title: z.string().min(1).max(2_000),
    message: z.string().max(800_000).optional(),
    details: z.object({
      label: z.string().min(1).max(2_000),
      content: z.string().max(800_000),
      format: z.enum(["text", "json"]).optional(),
    }).strict().optional(),
    confirmLabel: z.string().min(1).max(120).optional(),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal("input"),
    sessionId: z.string().min(1).max(256),
    title: z.string().min(1).max(2_000),
    placeholder: z.string().max(2_000).optional(),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal("editor"),
    sessionId: z.string().min(1).max(256),
    title: z.string().min(1).max(2_000),
    prefill: z.string().max(60_000).optional(),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal("model_selection"),
    sessionId: z.string().min(1).max(256),
    title: z.string().min(1).max(512),
    currentModelRef: z.string().min(3).max(512).optional(),
    query: z.string().max(512).optional(),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal("ui"),
    sessionId: z.string().min(1).max(256),
    toolCallId: z.string().min(1).max(TOOL_CALL_ID_MAX_LENGTH),
    presentation: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("html"), html: z.string().min(1).max(200_000), interactive: z.boolean(), token: z.string().min(32).max(256) }).strict(),
      z.object({ kind: z.literal("questions"), questions: z.array(uiQuestionSchema).min(1).max(20) }).strict(),
    ]),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal("debug"),
    sessionId: z.string().min(1).max(256),
    title: z.string().min(1).max(512),
    activeTools: z.array(z.string().min(1).max(256)).max(1_000),
    tools: z.array(z.object({
      name: z.string().min(1).max(256),
      description: z.string().max(DEBUG_TOOL_TEXT_LIMITS.description),
      active: z.boolean(),
      source: z.string().max(DEBUG_TOOL_TEXT_LIMITS.source),
      path: z.string().max(DEBUG_TOOL_TEXT_LIMITS.path),
    }).strict()).max(1_000),
    rawTranscript: z.string().max(2_000_000),
  }),
]);
export type AppInteraction = z.infer<typeof appInteractionSchema>;

export const appInteractionResponseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("action_card"), interactionId: z.uuid() }).strict(),
  z.object({ kind: z.literal("credential_select"), interactionId: z.uuid(), selection: vaultKeySelectionSchema, hostApproval: vaultHostApprovalSchema.optional() }).strict(),
  z.object({ kind: z.literal("vault_input"), interactionId: z.uuid(), status: z.literal("saved"), reference: vaultReferenceSchema }).strict(),
  z.object({
    kind: z.literal("select"),
    interactionId: z.uuid(),
    value: z.string().max(2_000),
  }),
  z.object({
    kind: z.literal("confirm"),
    interactionId: z.uuid(),
    confirmed: z.boolean(),
  }),
  z.object({
    kind: z.literal("input"),
    interactionId: z.uuid(),
    value: z.string().max(10_000),
  }),
  z.object({
    kind: z.literal("editor"),
    interactionId: z.uuid(),
    value: z.string().max(60_000),
  }),
  z.object({
    kind: z.literal("ui"),
    interactionId: z.uuid(),
    value: boundedJsonValueSchema,
  }),
  z.object({
    kind: z.literal("model_selection"),
    interactionId: z.uuid(),
    modelRef: z.string().min(3).max(512),
  }),
  z.object({
    kind: z.literal("cancel"),
    interactionId: z.uuid(),
  }),
]);
export type AppInteractionResponse = z.infer<typeof appInteractionResponseSchema>;
