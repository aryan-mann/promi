import { z } from "zod";

export const appCommandSchema = z.object({
  name: z.string().regex(/^[^\s/]+$/).max(128),
  description: z.string().max(500),
  argumentHint: z.string().max(200).optional(),
  source: z.enum(["command", "prompt", "skill"]),
});
export type AppCommand = z.infer<typeof appCommandSchema>;

export const appCommandCompletionRequestSchema = z.object({
  command: z.string().regex(/^[^\s/]+$/).max(128),
  prefix: z.string().max(2_000),
}).strict();
export type AppCommandCompletionRequest = z.infer<typeof appCommandCompletionRequestSchema>;

export const appCommandCompletionSchema = z.object({
  value: z.string().max(2_000),
  label: z.string().max(2_000),
  description: z.string().max(2_000).optional(),
}).strict();
export type AppCommandCompletion = z.infer<typeof appCommandCompletionSchema>;

export const appReloadResultSchema = z
  .object({
    reloaded: z.number().int().nonnegative(),
  })
  .strict();
export type AppReloadResult = z.infer<typeof appReloadResultSchema>;
