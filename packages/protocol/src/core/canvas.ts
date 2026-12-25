import { z } from "zod";
import { computerCanvasConfigSchema } from "../computers.js";
import { trustedDirectoryPathSchema } from "./filesystem.js";

export const presentFileConfigSchema = z
  .object({
    path: z.string().min(1).max(4_096),
  })
  .strict();
export type PresentFileConfig = z.infer<typeof presentFileConfigSchema>;

export const localReviewConfigSchema = z
  .object({
    repoPath: z.string().min(1).max(4_096),
  })
  .strict();
export type LocalReviewConfig = z.infer<typeof localReviewConfigSchema>;

export const presentItemSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file"), config: presentFileConfigSchema }).strict(),
  z.object({ kind: z.literal("local_review"), config: localReviewConfigSchema }).strict(),
]);
export type PresentItem = z.infer<typeof presentItemSchema>;

/** Durable canvas layout identity. Older layouts can contain an expired loopback URL. */
export const mcpAppConfigSchema = z
  .object({
    appId: z.uuid(),
    serverName: z.string().min(1).max(256),
    toolName: z.string().min(1).max(256),
    url: z.string().max(4_096).refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
    }, "MCP App host pages are loopback HTTP URLs").optional(),
  })
  .strict();
export type McpAppConfig = z.infer<typeof mcpAppConfigSchema>;

/** What the canvas can be asked to show: a model's `present_item` request or an MCP App. */
export const canvasPresentationItemSchema = z.discriminatedUnion("kind", [
  ...presentItemSchema.options,
  z.object({ kind: z.literal("mcp_app"), config: mcpAppConfigSchema }).strict(),
  z.object({ kind: z.literal("computer"), config: computerCanvasConfigSchema }).strict(),
]);
export type CanvasPresentationItem = z.infer<typeof canvasPresentationItemSchema>;

export const canvasPresentationSchema = z
  .object({
    id: z.uuid(),
    sessionId: z.string().min(1).max(256),
    item: canvasPresentationItemSchema,
    createdAt: z.number().int().nonnegative(),
    /**
     * When a canvas first showed this item. A presentation opens a tab once; windows that load later
     * skip items already shown, so a tab the user closed does not come back.
     */
    openedAt: z.number().int().nonnegative().optional(),
    /** Set when an MCP App's adapter session ended; the canvas then stops showing its page. */
    closed: z.object({ at: z.number().int().nonnegative(), reason: z.string().max(256) }).strict().optional(),
  })
  .strict();
export type CanvasPresentation = z.infer<typeof canvasPresentationSchema>;

export const canvasPresentationOpenedResultSchema = z.object({ opened: z.boolean() }).strict();
export type CanvasPresentationOpenedResult = z.infer<typeof canvasPresentationOpenedResultSchema>;

export const canvasFileListRequestSchema = z
  .object({
    offset: z.number().int().nonnegative().optional(),
    path: trustedDirectoryPathSchema.optional(),
  })
  .strict();
export type CanvasFileListRequest = z.infer<typeof canvasFileListRequestSchema>;

export const canvasFileEntrySchema = z
  .object({
    name: z.string().min(1).max(1_024),
    path: trustedDirectoryPathSchema,
    kind: z.enum(["directory", "file"]),
    size: z.number().int().nonnegative().optional(),
  })
  .strict();
export type CanvasFileEntry = z.infer<typeof canvasFileEntrySchema>;

export const canvasFileListSchema = z
  .object({
    path: trustedDirectoryPathSchema.nullable(),
    entries: z.array(canvasFileEntrySchema).max(500),
    truncated: z.boolean(),
  })
  .strict();
export type CanvasFileList = z.infer<typeof canvasFileListSchema>;

export const canvasFileReadRequestSchema = z
  .object({
    path: trustedDirectoryPathSchema,
  })
  .strict();
export type CanvasFileReadRequest = z.infer<typeof canvasFileReadRequestSchema>;

/** Most bytes of one file the canvas reads; longer text files arrive cut and marked truncated. */
export const MAX_CANVAS_FILE_PREVIEW_BYTES = 20 * 1024 * 1024;
/** Largest text file the canvas edits and saves; bigger files open read only. */
export const MAX_CANVAS_FILE_EDIT_BYTES = 1024 * 1024;
/** The revision of empty text. Saving against it creates a file that does not exist yet. */
export const EMPTY_CANVAS_FILE_REVISION = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
/** CSV and TSV files open in the table editor, which reads and saves files up to this size. */
export const MAX_CANVAS_TABLE_FILE_BYTES = 25 * 1024 * 1024;

export type CanvasTableKind = "csv" | "tsv";

/** The table format of a CSV or TSV path, by its extension. */
export function canvasTableKind(path: string): CanvasTableKind | undefined {
  if (/\.csv$/i.test(path)) return "csv";
  if (/\.tsv$/i.test(path)) return "tsv";
  return undefined;
}

export interface CanvasFileLimits {
  /** Bytes read for the canvas; a longer file arrives truncated. */
  readonly readBytes: number;
  /** Largest file the canvas edits and saves. */
  readonly editBytes: number;
}

/** Size limits for one canvas file. Tables get more room than other text files. */
export function canvasFileLimits(path: string): CanvasFileLimits {
  return canvasTableKind(path)
    ? { readBytes: MAX_CANVAS_TABLE_FILE_BYTES, editBytes: MAX_CANVAS_TABLE_FILE_BYTES }
    : { readBytes: MAX_CANVAS_FILE_PREVIEW_BYTES, editBytes: MAX_CANVAS_FILE_EDIT_BYTES };
}
/** A rendered HTML file is posted back for its preview, so it shares the file preview bound. */
export const MAX_HTML_PREVIEW_BYTES = MAX_CANVAS_FILE_PREVIEW_BYTES;
export const htmlPreviewCreateSchema = z
  .object({
    html: z.string().max(MAX_HTML_PREVIEW_BYTES),
  })
  .strict();
export type HtmlPreviewCreate = z.infer<typeof htmlPreviewCreateSchema>;

export const htmlPreviewCapabilitySchema = z
  .object({
    path: z.string().regex(/^\/app\/sessions\/[^/]+\/html-previews\/[A-Za-z0-9_-]{43}$/),
  })
  .strict();
export type HtmlPreviewCapability = z.infer<typeof htmlPreviewCapabilitySchema>;

export const mcpAppViewSchema = htmlPreviewCapabilitySchema.extend({
  viewToken: z.uuid(),
  serverResources: z.boolean(),
  arguments: z.record(z.string(), z.json()),
  result: z.record(z.string(), z.json()),
});
export type McpAppView = z.infer<typeof mcpAppViewSchema>;

export const mcpAppViewScopeSchema = z.object({ viewToken: z.uuid() }).strict();
export const mcpAppRequestSchema = z.discriminatedUnion("method", [
  mcpAppViewScopeSchema.extend({ method: z.literal("tools/call"), name: z.string().min(1).max(128), arguments: z.record(z.string(), z.json()).optional() }),
  mcpAppViewScopeSchema.extend({ method: z.literal("resources/read"), uri: z.string().min(1).max(4096) }),
]);
export type McpAppRequest = z.infer<typeof mcpAppRequestSchema>;

export const canvasFileWriteRequestSchema = z
  .object({
    path: trustedDirectoryPathSchema,
    // Core checks the exact limit for the path; this only bounds the largest case.
    content: z.string().max(MAX_CANVAS_TABLE_FILE_BYTES),
    revision: z.string().regex(/^[a-f\d]{64}$/),
  })
  .strict();
export type CanvasFileWriteRequest = z.infer<typeof canvasFileWriteRequestSchema>;

/** Enough separate changed places for any edit session short of rewriting the file. */
export const MAX_CANVAS_FILE_PATCH_EDITS = 10_000;

/** Replace `start` to `end` of the text as last read, counted in UTF-16 code units. */
export const canvasFileTextEditSchema = z
  .object({
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    text: z.string().max(MAX_CANVAS_TABLE_FILE_BYTES),
  })
  .strict()
  .refine((edit) => edit.start <= edit.end, "An edit cannot end before it starts");
export type CanvasFileTextEdit = z.infer<typeof canvasFileTextEditSchema>;

/** Save a large file by sending only what changed since `revision`. */
export const canvasFilePatchRequestSchema = z
  .object({
    path: trustedDirectoryPathSchema,
    revision: z.string().regex(/^[a-f\d]{64}$/),
    /** In order and not overlapping, all against the text as last read. */
    edits: z.array(canvasFileTextEditSchema).max(MAX_CANVAS_FILE_PATCH_EDITS),
    /** Length of the edited text, checked before anything is written. */
    length: z.number().int().nonnegative(),
  })
  .strict();
export type CanvasFilePatchRequest = z.infer<typeof canvasFilePatchRequestSchema>;

export const canvasFileRenameRequestSchema = z
  .object({
    path: trustedDirectoryPathSchema,
    name: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[^/\\\u0000]+$/)
      .refine((name) => name !== "." && name !== "..", "Invalid file name"),
  })
  .strict();
export type CanvasFileRenameRequest = z.infer<typeof canvasFileRenameRequestSchema>;

export const canvasFileDeleteRequestSchema = z
  .object({ path: trustedDirectoryPathSchema })
  .strict();
export type CanvasFileDeleteRequest = z.infer<typeof canvasFileDeleteRequestSchema>;

const canvasFileContentBase = {
  name: z.string().min(1).max(1_024),
  path: trustedDirectoryPathSchema,
  size: z.number().int().nonnegative(),
  writable: z.boolean(),
  revision: z.string().regex(/^[a-f\d]{64}$/),
};

export const canvasTextFileContentSchema = z
  .object({
    kind: z.literal("text"),
    ...canvasFileContentBase,
    content: z.string(),
    truncated: z.boolean(),
    /** Writable here, read in full and small enough to save. */
    editable: z.boolean(),
  })
  .strict();
export type CanvasTextFileContent = z.infer<typeof canvasTextFileContentSchema>;

/** A saved file without its text, which the client already has. */
export const canvasFileSavedSchema = z.object(canvasFileContentBase).strict();
export type CanvasFileSaved = z.infer<typeof canvasFileSavedSchema>;

export const canvasImageFileContentSchema = z
  .object({
    kind: z.literal("image"),
    ...canvasFileContentBase,
    contentType: z.enum(["image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"]),
  })
  .strict();
export type CanvasImageFileContent = z.infer<typeof canvasImageFileContentSchema>;

export const canvasPdfFileContentSchema = z
  .object({
    kind: z.literal("pdf"),
    ...canvasFileContentBase,
    contentType: z.literal("application/pdf"),
  })
  .strict();
export type CanvasPdfFileContent = z.infer<typeof canvasPdfFileContentSchema>;

export const canvasFileContentSchema = z.discriminatedUnion("kind", [
  canvasTextFileContentSchema,
  canvasImageFileContentSchema,
  canvasPdfFileContentSchema,
]);
export type CanvasFileContent = z.infer<typeof canvasFileContentSchema>;
