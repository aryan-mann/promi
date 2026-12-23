import { z } from "zod";
import { sessionHistoryItemSchema } from "../transcript.js";
import { timezoneSchema } from "./internal.js";

export const MAX_SESSION_IMAGES = 4;
export const MAX_CHAT_UPLOAD_BYTES = 20 * 1024 * 1024;
export const chatUploadSchema = z.object({
  name: z.string().min(1).max(255),
  path: z.string().min(1),
  size: z.number().int().nonnegative().max(MAX_CHAT_UPLOAD_BYTES),
}).strict();
export type ChatUpload = z.infer<typeof chatUploadSchema>;

export const MAX_SESSION_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_SESSION_MESSAGE_CHARS = 60_000;

/**
 * Composer autocomplete from extensions (Pi `ctx.ui.addAutocompleteProvider`). The browser sends
 * its own draft and caret; the core runs the chat's provider chain and returns suggestions or the
 * completed text. Nothing is broadcast: only the asking composer changes.
 */
export const MAX_COMPOSER_SUGGESTIONS = 50;
const composerDraftTextSchema = z.string().max(MAX_SESSION_MESSAGE_CHARS);
const composerCursorSchema = z.number().int().min(0).max(MAX_SESSION_MESSAGE_CHARS);
const composerSuggestionItemSchema = z.object({
  value: z.string().max(2_000),
  label: z.string().max(2_000),
  description: z.string().max(2_000).optional(),
}).strict();
export type ComposerSuggestionItem = z.infer<typeof composerSuggestionItemSchema>;

export const composerAutocompleteSchema = z.object({
  triggerCharacters: z.array(z.string().min(1).max(4)).max(32),
  generation: z.number().int().nonnegative(),
}).strict();
export type ComposerAutocomplete = z.infer<typeof composerAutocompleteSchema>;

export const composerSuggestionRequestSchema = z.object({
  text: composerDraftTextSchema,
  cursor: composerCursorSchema,
  force: z.boolean().optional(),
}).strict().refine((input) => input.cursor <= input.text.length, { message: "The cursor is outside the text", path: ["cursor"] });
export type ComposerSuggestionRequest = z.infer<typeof composerSuggestionRequestSchema>;

export const composerSuggestionsSchema = z.object({
  items: z.array(composerSuggestionItemSchema).max(MAX_COMPOSER_SUGGESTIONS),
  prefix: z.string().max(2_000),
  generation: z.number().int().nonnegative(),
}).strict();
export type ComposerSuggestions = z.infer<typeof composerSuggestionsSchema>;

export const composerCompletionRequestSchema = z.object({
  text: composerDraftTextSchema,
  cursor: composerCursorSchema,
  item: composerSuggestionItemSchema,
  prefix: z.string().max(2_000),
  generation: z.number().int().nonnegative(),
}).strict().refine((input) => input.cursor <= input.text.length, { message: "The cursor is outside the text", path: ["cursor"] });
export type ComposerCompletionRequest = z.infer<typeof composerCompletionRequestSchema>;

export const composerCompletionSchema = z.object({
  text: z.string().max(MAX_SESSION_MESSAGE_CHARS + 4_000),
  cursor: z.number().int().min(0),
}).strict().refine((result) => result.cursor <= result.text.length, { message: "The cursor is outside the text", path: ["cursor"] });
export type ComposerCompletion = z.infer<typeof composerCompletionSchema>;
const MAX_SESSION_IMAGE_BASE64_CHARS = Math.ceil(MAX_SESSION_IMAGE_BYTES / 3) * 4;
const base64DataPattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const sessionImageSchema = z
  .object({
    data: z.string().min(4).max(MAX_SESSION_IMAGE_BASE64_CHARS).regex(base64DataPattern),
    mimeType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
  })
  .strict();
export type SessionImage = z.infer<typeof sessionImageSchema>;

export const sessionMessageSchema = z
  .object({
    text: z.string().max(MAX_SESSION_MESSAGE_CHARS),
    timezone: timezoneSchema.optional(),
    images: z.array(sessionImageSchema).max(MAX_SESSION_IMAGES).default([]),
  })
  .strict()
  .refine(
    ({ text, images }) => text.trim().length > 0 || images.length > 0,
    "Enter a message or attach an image",
  );
export type SessionMessage = z.infer<typeof sessionMessageSchema>;

export const sessionInterruptSchema = sessionMessageSchema;
export type SessionInterrupt = z.infer<typeof sessionInterruptSchema>;

export const conversationMessageIdSchema = z
  .string()
  .regex(/^(m-\d+|h-[A-Za-z0-9_-]+|d-[1-9]\d*-(?:0|[1-9]\d*))$/)
  .max(128);

export const conversationRewindSchema = z.object({
  messageId: conversationMessageIdSchema,
  // Old text-only callers must not silently lose retained attachments.
  retainImages: z.boolean().optional(),
}).strict();
export type ConversationRewind = z.infer<typeof conversationRewindSchema>;

export const conversationReplaySchema = conversationRewindSchema.extend({
  model: z.object({
    provider: z.string().min(1).max(128),
    id: z.string().min(1).max(256),
  }).strict(),
});
export type ConversationReplay = z.infer<typeof conversationReplaySchema>;

export const MAX_SESSION_HISTORY_TURNS = 80;

export const sessionHistoryQuerySchema = z
  .object({
    before: conversationMessageIdSchema.optional(),
    limit: z.number().int().min(1).max(MAX_SESSION_HISTORY_TURNS).optional(),
  })
  .strict();
export type SessionHistoryQuery = z.infer<typeof sessionHistoryQuerySchema>;

// HTTP history and live Chord state share one canonical transcript contract.
export { SessionHistoryItemSchema, sessionHistoryItemSchema, type SessionHistoryItem } from "../transcript.js";

export const sessionHistorySchema = z
  .object({
    items: z.array(sessionHistoryItemSchema),
    nextBefore: conversationMessageIdSchema.nullable(),
  })
  .strict();
export type SessionHistory = z.infer<typeof sessionHistorySchema>;

export const sessionTrajectorySchema = z.object({
  sessionId: z.string().min(1).max(256),
  title: z.string().min(1).max(120),
  revision: z.string().min(1).max(128),
  updatedAt: z.number().int().nonnegative(),
  items: z.array(sessionHistoryItemSchema).max(160),
}).strict();
export type SessionTrajectory = z.infer<typeof sessionTrajectorySchema>;

export const conversationRewindResultSchema = z.object({
  text: z.string().max(60_000),
  images: z.array(sessionImageSchema).max(MAX_SESSION_IMAGES).optional(),
  attachmentNotice: z.string().max(500).optional(),
}).strict();
export type ConversationRewindResult = z.infer<typeof conversationRewindResultSchema>;
