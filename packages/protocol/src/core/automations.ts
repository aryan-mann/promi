import { z } from "zod";

export const automationTriggerSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("schedule"),
      cron: z.string().trim().min(1).max(200),
      timezone: z.string().trim().min(1).max(200),
    })
    .strict(),
  z.object({ kind: z.literal("manual") }).strict(),
]);
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;

export const automationRunVisibilitySchema = z.enum(["listed", "hidden"]);
export type AutomationRunVisibility = z.infer<typeof automationRunVisibilitySchema>;

const automationModelSchema = z.object({
  provider: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(256),
}).strict();
const automationThinkingLevelSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const AUTOMATION_PROMPT_MAX_LENGTH = 120_000;

export const automationSchema = z
  .object({
    id: z.uuid(),
    revision: z.number().int().positive(),
    name: z.string().trim().min(1).max(120),
    enabled: z.boolean(),
    trigger: automationTriggerSchema,
    prompt: z.string().trim().min(1).max(AUTOMATION_PROMPT_MAX_LENGTH),
    runVisibility: automationRunVisibilitySchema,
    inputSchema: z.record(z.string(), z.json()).optional(),
    model: automationModelSchema.optional(),
    thinkingLevel: automationThinkingLevelSchema.optional(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    nextRunAt: z.number().int().nonnegative().optional(),
    lastRunAt: z.number().int().nonnegative().optional(),
  })
  .strict();
export type Automation = z.infer<typeof automationSchema>;

export const automationRunSchema = z
  .object({
    id: z.uuid(),
    automationId: z.uuid(),
    sessionId: z.uuid(),
    // Retired webhook triggers remain readable in run history.
    triggerKind: z.enum(["manual", "schedule", "webhook"]),
    status: z.enum(["queued", "running", "completed", "failed"]),
    triggeredAt: z.number().int().nonnegative(),
    startedAt: z.number().int().nonnegative().optional(),
    completedAt: z.number().int().nonnegative().optional(),
    error: z.string().max(4_000).optional(),
  })
  .strict();
export type AutomationRun = z.infer<typeof automationRunSchema>;

export const automationCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    enabled: z.boolean().default(true),
    trigger: automationTriggerSchema,
    prompt: z.string().trim().min(1).max(AUTOMATION_PROMPT_MAX_LENGTH),
    runVisibility: automationRunVisibilitySchema.default("hidden"),
    inputSchema: z.record(z.string(), z.json()).optional(),
    model: automationModelSchema,
    thinkingLevel: automationThinkingLevelSchema,
  })
  .strict();
export type AutomationCreate = z.infer<typeof automationCreateSchema>;

export const automationUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    trigger: automationTriggerSchema.optional(),
    prompt: z.string().trim().min(1).max(AUTOMATION_PROMPT_MAX_LENGTH).optional(),
    runVisibility: automationRunVisibilitySchema.optional(),
    inputSchema: z.record(z.string(), z.json()).nullable().optional(),
    model: automationModelSchema.optional(),
    thinkingLevel: automationThinkingLevelSchema.optional(),
  })
  .strict()
  .refine((update) => Object.keys(update).length > 0, "At least one automation field is required");
export type AutomationUpdate = z.infer<typeof automationUpdateSchema>;

export const automationRunRequestSchema = z.object({
  arguments: z.record(z.string(), z.json()).optional(),
}).strict();
export type AutomationRunRequest = z.infer<typeof automationRunRequestSchema>;
