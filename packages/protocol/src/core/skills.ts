import { z } from "zod";

export const skillIdSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64);
export const skillStateSchema = z
  .object({
    id: skillIdSchema,
    name: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(1_024),
    enabled: z.boolean(),
    core: z.boolean(),
    source: z.enum(["built-in", "installed", "shared", "package"]),
  })
  .strict();
export type SkillState = z.infer<typeof skillStateSchema>;

export const skillUpdateSchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();
export type SkillUpdate = z.infer<typeof skillUpdateSchema>;

export const MAX_SKILL_DOCUMENT_BYTES = 512 * 1024;
export const skillDocumentUpdateSchema = z.object({
  content: z.string().max(MAX_SKILL_DOCUMENT_BYTES),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const skillDocumentSchema = skillDocumentUpdateSchema.extend({ editable: z.boolean() });
export type SkillDocument = z.infer<typeof skillDocumentSchema>;
export type SkillDocumentUpdate = z.infer<typeof skillDocumentUpdateSchema>;
