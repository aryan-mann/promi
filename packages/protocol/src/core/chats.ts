import { z } from "zod";
import { trustedDirectoryGrantSchema } from "./filesystem.js";
import { chatTagSchema } from "./tags.js";

export const chatInfoSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(1_000),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type ChatInfo = z.infer<typeof chatInfoSchema>;

export const MAX_CHAT_EMOJI_CODE_UNITS = 32;
/** A snooze with no end time: the latest instant a JavaScript Date can represent. */
export const CHAT_SNOOZE_INDEFINITE = 8_640_000_000_000_000;
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const VISIBLE_GRAPHEME = /[\p{L}\p{N}\p{P}\p{S}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
const UNSAFE_GRAPHEME = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u;

/** Return the normalized single visible grapheme, or undefined when the value is not one. */
export function normalizeChatEmoji(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CHAT_EMOJI_CODE_UNITS) return undefined;
  const graphemes = [...graphemeSegmenter.segment(trimmed)];
  if (graphemes.length !== 1) return undefined;
  if (!VISIBLE_GRAPHEME.test(trimmed) || UNSAFE_GRAPHEME.test(trimmed)) return undefined;
  return trimmed;
}

/** One visible character: a letter, symbol, or emoji, including multi-code-point emoji. */
export const chatEmojiValueSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_CHAT_EMOJI_CODE_UNITS)
  .refine((value) => normalizeChatEmoji(value) === value, {
    message: "Chat emoji must be a single visible character",
  });
export const chatVisibilitySchema = z.enum(["foreground", "background"]);
export type ChatVisibility = z.infer<typeof chatVisibilitySchema>;
export const chatFieldSetBySchema = z.enum(["user", "model"]);
export type ChatFieldSetBy = z.infer<typeof chatFieldSetBySchema>;
/** A null value set by the user records a deliberate removal the model must not undo. */
export const chatEmojiSchema = z
  .object({
    value: chatEmojiValueSchema.nullable(),
    setBy: chatFieldSetBySchema,
  })
  .strict();
export type ChatEmoji = z.infer<typeof chatEmojiSchema>;

/** How a chat's transcript is drawn: with its work visible, or as texting-style message bubbles. */
export const chatDisplayModeSchema = z.enum(["default", "simple"]);
export type ChatDisplayMode = z.infer<typeof chatDisplayModeSchema>;

/**
 * Why a chat nests under its `parentChatId` in the sidebar: the parent started it as a sub-thread,
 * or it is a `/fork` of the parent. Other parented chats are ordinary standalone chats.
 */
export const chatParentRelationSchema = z.enum(["subthread", "fork"]);
export type ChatParentRelation = z.infer<typeof chatParentRelationSchema>;

/** Chat resources are a small, model-maintained list of live links for the chat's current work. */
export const MAX_CHAT_RESOURCES = 12;
export const MAX_CHAT_RESOURCE_TITLE_LENGTH = 100;
export const MAX_CHAT_RESOURCE_DESCRIPTION_LENGTH = 300;
export const MAX_CHAT_RESOURCE_URI_LENGTH = 2_048;

// Control characters (including newlines) would break the one-line popover rows.
const CONTROL_CHARACTERS = /\p{Cc}/u;

/** The absolute path a `file://` URL for this machine names, or undefined when it is not one. */
function localFileUrlPath(uri: string): string | undefined {
  if (!/^file:\/\//iu.test(uri) || !URL.canParse(uri)) return undefined;
  const url = new URL(uri);
  if ((url.hostname && url.hostname !== "localhost") || url.search || url.hash) return undefined;
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
}

function localPathProblem(path: string): string | undefined {
  if (path.startsWith("//")) return "Use an absolute path or a full https:// URL";
  // Spaces are ordinary in file names; other whitespace would break the one-line rows.
  if (CONTROL_CHARACTERS.test(path) || /[^\S ]/u.test(path)) {
    return "Local paths cannot contain line breaks, tabs or control characters";
  }
  return undefined;
}

/**
 * Why a resource URI is not openable, or undefined when it is. Accepts http(s) URLs without
 * embedded credentials, and absolute local paths (plain or as `file://` URLs) that open in the canvas.
 */
export function chatResourceUriProblem(uri: string): string | undefined {
  if (CONTROL_CHARACTERS.test(uri)) return "Resource URIs cannot contain control characters";
  if (/^file:/iu.test(uri)) {
    const path = localFileUrlPath(uri);
    return path === undefined
      ? "A file URL must name an absolute path on this machine, such as file:///home/me/report.md"
      : localPathProblem(path);
  }
  if (uri.startsWith("/")) return localPathProblem(uri);
  if (/\s/u.test(uri)) return "Resource URLs cannot contain whitespace";
  if (!URL.canParse(uri)) {
    return "Use an http(s) URL or an absolute local path";
  }
  const url = new URL(uri);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "Only http, https, file URLs and absolute local paths are allowed";
  }
  if (!url.hostname) return "Resource URLs need a host";
  if (url.username || url.password) return "Resource URLs cannot contain credentials";
  return undefined;
}

/** Stores a valid `file://` URL as its plain absolute path, so each file has one form. */
export function normalizeChatResourceUri(uri: string): string {
  return localFileUrlPath(uri) ?? uri;
}

export const chatResourceSchema = z
  .object({
    title: z.string().trim().min(1).max(MAX_CHAT_RESOURCE_TITLE_LENGTH)
      .refine((value) => !CONTROL_CHARACTERS.test(value), "Titles must be a single line"),
    description: z.string().trim().min(1).max(MAX_CHAT_RESOURCE_DESCRIPTION_LENGTH)
      .refine((value) => !CONTROL_CHARACTERS.test(value), "Descriptions must be a single line"),
    uri: z.string().trim().min(1).max(MAX_CHAT_RESOURCE_URI_LENGTH)
      .superRefine((value, context) => {
        const problem = chatResourceUriProblem(value);
        if (problem) context.addIssue({ code: "custom", message: problem });
      })
      .transform(normalizeChatResourceUri),
  })
  .strict();
export type ChatResource = z.infer<typeof chatResourceSchema>;

export const chatResourceListSchema = z
  .array(chatResourceSchema)
  .max(MAX_CHAT_RESOURCES)
  .superRefine((resources, context) => {
    const seen = new Set<string>();
    resources.forEach((resource, index) => {
      if (seen.has(resource.uri)) {
        context.addIssue({ code: "custom", path: [index, "uri"], message: `Duplicate resource URI ${resource.uri}` });
      }
      seen.add(resource.uri);
    });
  });

// A surface is a plugin page, not a conversation. Only its public identity crosses the wire.
const surfaceName = z.string().min(1).refine(value =>
  value === value.trim() && !/[\p{Cc}\p{Cs}]/u.test(value));

export const chatMetadataSchema = z.object({
  id: z.string().min(1).max(256),
  parentChatId: z.string().min(1).max(256).optional(),
  /** Present when this chat nests under its parent chat; see `chatParentRelationSchema`. */
  parentRelation: chatParentRelationSchema.optional(),
  title: z.string().min(1).max(120),
  emoji: chatEmojiSchema.optional(),
  description: z.string().max(1_000).optional(),
  kind: z.enum(["chat", "profile"]),
  surface: z.object({ provider: surfaceName.max(128), page: surfaceName.max(64) }).strict().optional(),
  tags: z.array(chatTagSchema).max(20),
  archived: z.boolean(),
  pinned: z.boolean().optional(),
  /** Durable origin, including runs no longer in the recent automation history. */
  automationRun: z.boolean().optional(),
  /** Presentation only. A missing choice is foreground. */
  visibility: chatVisibilitySchema.optional(),
  visibilitySetBy: chatFieldSetBySchema.optional(),
  snoozedTill: z.number().int().optional(),
  /** Who set the current snooze. A model cannot replace or clear an active snooze the user set. */
  snoozeSetBy: chatFieldSetBySchema.optional(),
  /** Chosen with `/display`; absent means the chat's layout decides. */
  displayMode: chatDisplayModeSchema.optional(),
  trustedDirectories: z.array(trustedDirectoryGrantSchema).max(100).default([]),
  /** Live links for the chat's current work; absent when there are none. */
  resources: chatResourceListSchema.optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  lastMessageAt: z.number().int(),
  messageCount: z.number().int().nonnegative(),
  lastCompletedAt: z.number().int().optional(),
  /** Finished replies since the user last looked; absent means none. */
  unreadCount: z.number().int().positive().optional(),
  /** When the first of those replies started. */
  firstUnreadAt: z.number().int().optional(),
  /** True with unread replies, an unreviewed notification, or after Mark as unread. */
  needsAttention: z.boolean(),
});
export type ChatMetadata = z.infer<typeof chatMetadataSchema>;

export const MAX_CHAT_INFO_HISTORY = 1_000;
export const chatDetailsSchema = chatMetadataSchema.extend({
  // Original non-secret target shown at approval, independent of later chat renames.
  surfaceTarget: chatInfoSchema.shape.title.optional(),
  infoHistory: z.array(chatInfoSchema).max(MAX_CHAT_INFO_HISTORY),
  infoHistoryTruncated: z.boolean(),
});
export type ChatDetails = z.infer<typeof chatDetailsSchema>;

export const chatUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    emoji: chatEmojiValueSchema.nullable().optional(),
    archived: z.boolean().optional(),
    pinned: z.boolean().optional(),
    visibility: chatVisibilitySchema.optional(),
    snoozedTill: z.number().int().nullable().optional(),
  })
  .strict()
  .refine((update) => Object.keys(update).length > 0, "At least one chat field is required");
export type ChatUpdate = z.infer<typeof chatUpdateSchema>;

/** The user removing one link from a chat's list, named by its stored `uri`. */
export const chatResourceRemovalSchema = z
  .object({ uri: z.string().min(1).max(MAX_CHAT_RESOURCE_URI_LENGTH) })
  .strict();
export type ChatResourceRemoval = z.infer<typeof chatResourceRemovalSchema>;

export const piSessionImportCandidateSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().min(1).max(120),
  cwd: z.string().max(4_000),
  updatedAt: z.number().finite(),
  messageCount: z.number().int().nonnegative(),
}).strict();
export const piSessionImportCandidatesSchema = z.array(piSessionImportCandidateSchema).max(10_000);
export const piSessionImportRequestSchema = z.object({
  ids: z.array(piSessionImportCandidateSchema.shape.id).max(10_000).optional(),
}).strict();
export type PiSessionImportCandidate = z.infer<typeof piSessionImportCandidateSchema>;

export const piSessionImportResultSchema = z
  .object({
    imported: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  })
  .strict();
export type PiSessionImportResult = z.infer<typeof piSessionImportResultSchema>;

export const chatSearchQuerySchema = z
  .object({
    query: z.string().trim().min(1).max(200),
  })
  .strict();
export type ChatSearchQuery = z.infer<typeof chatSearchQuerySchema>;

export const chatSearchResultSchema = z
  .object({
    chatId: z.string().min(1).max(256),
    title: z.string().min(1).max(120),
    snippet: z.string().max(240).optional(),
    archived: z.boolean(),
    updatedAt: z.number().int(),
  })
  .strict();
export type ChatSearchResult = z.infer<typeof chatSearchResultSchema>;

export const chatSearchResponseSchema = z
  .object({
    results: z.array(chatSearchResultSchema).max(30),
  })
  .strict();
export type ChatSearchResponse = z.infer<typeof chatSearchResponseSchema>;
