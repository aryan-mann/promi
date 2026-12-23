import { z } from "zod";

export const chatTagSchema = z.uuid();
export type ChatTag = z.infer<typeof chatTagSchema>;

export const chatTagNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(32);
export const chatTagColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const chatTagDescriptionSchema = z.string().trim().max(500);
export const chatTagDefinitionSchema = z
  .object({
    id: chatTagSchema,
    name: chatTagNameSchema,
    description: chatTagDescriptionSchema.optional(),
    color: chatTagColorSchema,
  })
  .strict();
export type ChatTagDefinition = z.infer<typeof chatTagDefinitionSchema>;

export const chatTagCreateSchema = chatTagDefinitionSchema;
export type ChatTagCreate = z.infer<typeof chatTagCreateSchema>;
export const chatTagUpdateSchema = z
  .object({
    name: chatTagNameSchema.optional(),
    description: chatTagDescriptionSchema.optional(),
    color: chatTagColorSchema.optional(),
  })
  .strict()
  .refine((update) => Object.keys(update).length > 0, "At least one tag field is required");
export type ChatTagUpdate = z.infer<typeof chatTagUpdateSchema>;

export const chatTagOrderUpdateSchema = z
  .object({
    ids: z.array(chatTagSchema).max(100),
  })
  .strict()
  .superRefine(({ ids }, context) => {
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: "custom", message: "Tag order cannot contain duplicate IDs" });
    }
  });
export type ChatTagOrderUpdate = z.infer<typeof chatTagOrderUpdateSchema>;

export const chatTagCatalogUpdateSchema = z
  .object({
    tags: z.array(chatTagDefinitionSchema).max(100),
  })
  .strict()
  .superRefine(({ tags }, context) => {
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const tag of tags) {
      const name = tag.name.normalize("NFKC").toLocaleLowerCase();
      if (ids.has(tag.id)) {
        context.addIssue({ code: "custom", message: "Tag IDs must be unique" });
      }
      if (names.has(name)) {
        context.addIssue({ code: "custom", message: "Tag names must be unique" });
      }
      ids.add(tag.id);
      names.add(name);
    }
  });
export type ChatTagCatalogUpdate = z.infer<typeof chatTagCatalogUpdateSchema>;
