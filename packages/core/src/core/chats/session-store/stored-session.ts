import { statSync } from "node:fs";
import {
  chatDisplayModeSchema,
  chatEmojiSchema,
  chatFieldSetBySchema,
  chatVisibilitySchema,
  chatInfoSchema,
  chatMetadataSchema,
  chatParentRelationSchema,
  chatResourceListSchema,
  chatTagSchema,
  trustedDirectoryGrantSchema,
  trustedDirectoryPathSchema,
} from "@promi/protocol";
import { z } from "zod";

export const sessionKindSchema = z.enum(["chat", "profile"]);

const storedTrustedDirectorySchema = z.union([
  trustedDirectoryGrantSchema,
  trustedDirectoryPathSchema.transform((path) => ({ path, access: "read-write" as const })),
]);

export const storedSessionBaseSchema = z.object({
  id: z.string(),
  sessionFile: z.string(),
  cwd: z.string().optional(),
  title: z.string(),
  userManagedTitle: z.boolean().default(false),
  emoji: chatEmojiSchema.optional(),
  infos: z.array(chatInfoSchema).default([]),
  kind: sessionKindSchema,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  lastMessageAt: z.number().int().optional(),
  messageCount: z.number().int().nonnegative().default(0),
  lastCompletedAt: z.number().int().optional(),
  lastNotificationAt: z.number().int().optional(),
  lastViewedAt: z.number().int().optional(),
  importSource: z.string().max(4_096).optional(),
  parentChatId: z.string().min(1).optional(),
  /** Set when this chat nests under `parentChatId`; stored in `chat_subthreads`. */
  parentRelation: chatParentRelationSchema.optional(),
  /** The chat whose archiving also archived this one, so restoring that chat restores it too. */
  archivedByChatId: z.string().min(1).optional(),
  modelRef: z.string().optional(),
  archived: z.boolean().default(false),
  pinned: z.boolean().default(false),
  /** Read-only projection from automation_chat_origins; never written through the chat. */
  automationRun: z.boolean().optional(),
  visibility: chatVisibilitySchema.optional(),
  visibilitySetBy: chatFieldSetBySchema.optional(),
  snoozedTill: z.number().int().optional(),
  snoozeSetBy: chatFieldSetBySchema.optional(),
  displayMode: chatDisplayModeSchema.optional(),
  temporary: z.boolean().default(false),
  /** Replies the user has not seen yet; absent means none. Reset by the view receipt. */
  unreadCount: z.number().int().positive().optional(),
  /** When the first of those replies started, so a client can mark where they begin. */
  firstUnreadAt: z.number().int().optional(),
  trustedDirectories: z.array(storedTrustedDirectorySchema).max(100).default([]),
  resources: chatResourceListSchema.default([]),
});

const surfaceId = z.uuidv4();

// No normalization: distinct references must never collapse onto a different link.
const opaqueIdentity = z.string().min(1).max(2_048).refine(value =>
  value.trim().length > 0 && !/[\p{Cc}\p{Cs}]/u.test(value));
export const storedSurfaceSchema = chatMetadataSchema.shape.surface.unwrap().extend({
  reference: opaqueIdentity,
  source: opaqueIdentity,
  targetLabel: chatInfoSchema.shape.title.regex(/^[^\p{Cc}\p{Cs}\p{Bidi_Control}]+$/u),
});

export const storedSessionSchema = storedSessionBaseSchema
  .extend({
    tags: z.array(chatTagSchema).max(20).default([]),
    surface: storedSurfaceSchema.optional(),
  })
  // A missing or malformed link must never turn a virtual chat into a Pi target.
  .refine(row => row.surface
    ? row.id.startsWith("v:") && surfaceId.safeParse(row.id.slice(2)).success &&
      row.kind === "chat" && row.sessionFile === "" && !row.temporary && !row.parentChatId &&
      !row.automationRun && !row.modelRef && !row.cwd && !row.trustedDirectories.length
    : !row.id.startsWith("v:"), "Invalid virtual chat identity")
  .transform((session) => ({
    ...session,
    lastMessageAt:
      session.lastMessageAt ?? transcriptModifiedAt(session.sessionFile) ?? session.updatedAt,
  }));

export function reportSkippedSession(file: string, index: number): void {
  process.stderr.write(`Skipped invalid chat metadata row ${index} in ${file}\n`);
}

export function transcriptModifiedAt(sessionFile: string): number | undefined {
  if (!sessionFile) return undefined;
  try {
    return Math.round(statSync(sessionFile).mtimeMs);
  } catch {
    return undefined;
  }
}
