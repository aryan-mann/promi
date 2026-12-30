import { z } from "zod";

const revision = z.string().regex(/^[a-f0-9]{64}$/);
const body = z.string().trim().min(1).max(4000);
const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const dimension = z.number().finite().positive().max(1_000_000);
export const designLocationSchema = z.strictObject({
  boardId: z.string().min(1).max(240), boardTitle: z.string().max(240), component: z.string().min(1).max(200),
  tag: z.string().min(1).max(64),
  designId: z.string().min(1).max(128).optional(), designTitle: z.string().min(1).max(200).optional(),
  elementId: z.string().min(1).max(128).optional(),
  x: coordinate, y: coordinate, width: dimension, height: dimension,
});
export const designPickSchema = designLocationSchema.extend({ text: z.string().max(512), comment: z.string().max(4000) });
export const designAnchorSchema = designPickSchema.extend({ comment: body });
export type DesignPick = z.infer<typeof designPickSchema>;
export const discussionChangeSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("create"), anchor: designAnchorSchema }),
  z.strictObject({ type: z.literal("reply"), id: z.uuid(), body }),
  z.strictObject({ type: z.literal("resolve"), id: z.uuid(), resolved: z.boolean() }),
]);
export const designCommentsInputSchema = z.strictObject({
  path: z.string().min(1).max(8192), revision, previewRevision: revision.optional(),
  change: discussionChangeSchema.optional(),
});
export const discussionMessageSchema = z.strictObject({
  author: z.enum(["user", "assistant"]), body, createdAt: z.number().int().nonnegative().max(8_640_000_000_000_000),
});
export const designDiscussionSchema = z.strictObject({
  id: z.uuid(), anchor: designAnchorSchema, outdated: z.boolean(), resolved: z.boolean(),
  messages: z.array(discussionMessageSchema).min(1),
});
export const designCommentsResultSchema = z.strictObject({
  commentsFile: z.string().min(1), threads: z.array(designDiscussionSchema),
});
export type DesignCommentsInput = z.infer<typeof designCommentsInputSchema>;
export type DesignCommentsResult = z.infer<typeof designCommentsResultSchema>;
export type DesignDiscussion = z.infer<typeof designDiscussionSchema>;
export type DiscussionChange = z.infer<typeof discussionChangeSchema>;
