import { z } from "zod";

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(120),
  directory: z.string().max(4_096),
  coordinatorChatId: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  position: z.number().int().nonnegative().optional(),
  snoozedTill: z.number().int().optional(),
  archived: z.boolean(),
}).strict();
export type Project = z.infer<typeof projectSchema>;

export const projectCreateSchema = z.object({
  name: projectSchema.shape.name,
  instructions: z.string().max(60_000),
}).strict();
export type ProjectCreate = z.infer<typeof projectCreateSchema>;

export const projectSnoozeUpdateSchema = z.object({
  snoozedTill: z.number().int().nullable(),
}).strict();
export type ProjectSnoozeUpdate = z.infer<typeof projectSnoozeUpdateSchema>;

export const projectThreadSchema = z.object({
  projectId: z.uuid(),
  chatId: z.string(),
  name: z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  goal: z.string().max(60_000),
  createdAt: z.number().int(),
}).strict();
export type ProjectThread = z.infer<typeof projectThreadSchema>;

export const projectThreadCreateSchema = z.object({
  name: projectThreadSchema.shape.name,
  title: z.string().min(1).max(120),
  goal: projectThreadSchema.shape.goal,
  autostart: z.boolean().default(false),
}).strict().refine((request) => !request.autostart || request.goal.trim().length > 0, {
  path: ["goal"], message: "An autostarted thread needs an initial goal",
});
export type ProjectThreadCreate = z.infer<typeof projectThreadCreateSchema>;
