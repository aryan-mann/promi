import { z } from "zod";

/** Current-chat presentation only. Reminder text, check code and evidence stay off this boundary. */
export const scheduledDeferredWaitSchema = z.object({
  id: z.string().min(1).max(256),
  title: z.string().min(1).max(120).optional(),
  dueAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  intervalMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  status: z.enum(["pending", "delivering"]),
  poll: z.object({
    progress: z.number().min(0).max(1).optional(),
    checkCount: z.number().int().min(0).max(1_000),
    maxChecks: z.number().int().min(1).max(1_000),
    lastNote: z.string().max(501).optional(),
  }).optional(),
  lastError: z.string().max(501).optional(),
});

export const deferredWaitListResponseSchema = z.object({
  waits: z.array(scheduledDeferredWaitSchema),
});

export const deferredWaitCancelInputSchema = z.object({
  id: z.string().min(1).max(256),
}).strict();

export const deferredWaitCancelResultSchema = z.object({
  id: z.string().min(1).max(256),
  cancelled: z.boolean(),
});

export type ScheduledDeferredWait = z.infer<typeof scheduledDeferredWaitSchema>;
export type DeferredWaitListResponse = z.infer<typeof deferredWaitListResponseSchema>;
export type DeferredWaitCancelInput = z.infer<typeof deferredWaitCancelInputSchema>;
export type DeferredWaitCancelResult = z.infer<typeof deferredWaitCancelResultSchema>;
