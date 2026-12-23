import { z } from "zod";

/** User-authored order, not a model quality rating. Effort is always explicit (off for no effort). */
export const modelSelectorPairSchema = z.object({
  model: z.string().max(500).regex(/^[^/\s]+\/\S+$/, "Use a provider/model reference"),
  thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
}).strict();
export type ModelSelectorPair = z.infer<typeof modelSelectorPairSchema>;
export const modelSelectorPairsSchema = z.array(modelSelectorPairSchema).max(50).refine(
  (pairs) => new Set(pairs.map((pair) => JSON.stringify(pair))).size === pairs.length,
  "Each model and effort pair must be unique",
);
export const modelSelectorSettingsSchema = z.object({
  enabled: z.boolean(),
  pairs: modelSelectorPairsSchema,
}).strict();
export type ModelSelectorSettings = z.infer<typeof modelSelectorSettingsSchema>;
export const modelSelectorSettingsUpdateSchema = modelSelectorSettingsSchema.partial().extend({
  expectedRevision: z.number().int().nonnegative().optional(),
}).refine(
  (update) => update.enabled !== undefined || update.pairs !== undefined,
  "Change the selector toggle or its ranked pairs",
);
export type ModelSelectorSettingsUpdate = z.infer<typeof modelSelectorSettingsUpdateSchema>;
