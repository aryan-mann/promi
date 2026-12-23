import { z } from "zod";
import { TOOL_CALL_ID_MAX_LENGTH } from "../transcript.js";

/**
 * Long-running work that remains part of an active agent turn but can be interrupted separately.
 *
 * The presentation fields are deliberately generic so future tools can use the same lifecycle and
 * renderer without adding a new cross-process contract for every operation kind.
 */
export const interruptibleOperationSchema = z.object({
  id: z.uuid(),
  sessionId: z.string().min(1).max(256),
  toolCallId: z.string().min(1).max(TOOL_CALL_ID_MAX_LENGTH),
  kind: z.string().regex(/^[a-z][a-z0-9_-]*$/).max(64),
  label: z.string().min(1).max(512),
  startedAt: z.number().int().nonnegative(),
  expectedEndAt: z.number().int().nonnegative().optional(),
});
export type InterruptibleOperation = z.infer<typeof interruptibleOperationSchema>;

export const deferredWaitSummarySchema = z.object({
  count: z.number().int().positive(),
  nextDueAt: z.number().int().nonnegative(),
  progress: z.number().min(0).max(1).optional(),
}).strict();
export type DeferredWaitSummary = z.infer<typeof deferredWaitSummarySchema>;

export const sessionContextUsageSchema = z.object({
  tokens: z.number().int().nonnegative().nullable(),
  contextWindow: z.number().int().positive(),
  percent: z.number().nonnegative().nullable(),
});
export type SessionContextUsage = z.infer<typeof sessionContextUsageSchema>;

export const conversationMarkerSchema = z.object({
  id: z.string().min(1).max(256),
  type: z.literal("compaction"),
  timestamp: z.number().int().nonnegative(),
});
export type ConversationMarker = z.infer<typeof conversationMarkerSchema>;

export const compactionSummarySchema = z
  .object({
    id: z.string().min(1).max(256),
    timestamp: z.number().int().nonnegative(),
    summary: z.string().max(1_000_000),
  })
  .strict();
export type CompactionSummary = z.infer<typeof compactionSummarySchema>;

export const transientNoticeSchema = z.object({
  id: z.uuid(),
  sessionId: z.string().min(1).max(256),
  kind: z.literal("cache_miss"),
  message: z.string().min(1).max(500),
  missedTokens: z.number().int().positive(),
  estimatedAdditionalCost: z.number().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
});
export type TransientNotice = z.infer<typeof transientNoticeSchema>;

export const extensionUiNotificationSchema = z.object({
  id: z.uuid(),
  sessionId: z.string().min(1).max(256),
  message: z.string().min(1).max(10_000),
  level: z.enum(["info", "warning", "error"]),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
}).strict();
export type ExtensionUiNotification = z.infer<typeof extensionUiNotificationSchema>;

export const extensionUiStatusSchema = z.object({
  sessionId: z.string().min(1).max(256),
  key: z.string().min(1).max(256),
  text: z.string().min(1).max(2_000),
}).strict();
export type ExtensionUiStatus = z.infer<typeof extensionUiStatusSchema>;

export const extensionUiWidgetSchema = z.object({
  sessionId: z.string().min(1).max(256),
  key: z.string().min(1).max(256),
  lines: z.array(z.string().max(2_000)).max(100),
  placement: z.enum(["aboveEditor", "belowEditor"]),
}).strict();
export type ExtensionUiWidget = z.infer<typeof extensionUiWidgetSchema>;
