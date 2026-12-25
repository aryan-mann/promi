import { statSync } from "node:fs";
import {
  chatDisplayModeSchema,
  chatEmojiSchema,
  chatFieldSetBySchema,
  chatVisibilitySchema,
  chatInfoSchema,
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

export const storedSessionSchema = storedSessionBaseSchema
  .extend({ tags: z.array(chatTagSchema).max(20).default([]) })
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
