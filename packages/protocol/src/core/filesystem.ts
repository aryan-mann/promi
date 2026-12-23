import { z } from "zod";

export const trustedDirectoryPathSchema = z.string().trim().min(1).max(4_096);
export const trustedDirectoryAccessSchema = z.enum(["read", "read-write"]);
export type TrustedDirectoryAccess = z.infer<typeof trustedDirectoryAccessSchema>;
export const trustedDirectoryGrantSchema = z
  .object({
    path: trustedDirectoryPathSchema,
    access: trustedDirectoryAccessSchema,
  })
  .strict();
export type TrustedDirectoryGrant = z.infer<typeof trustedDirectoryGrantSchema>;

export const trustedDirectoryUpdateSchema = z
  .object({
    path: trustedDirectoryPathSchema,
    access: trustedDirectoryAccessSchema.default("read-write"),
  })
  .strict();
export type TrustedDirectoryUpdate = z.infer<typeof trustedDirectoryUpdateSchema>;

export const trustedDirectoryMutationSchema = z
  .object({
    add: z.array(trustedDirectoryGrantSchema).max(100).optional(),
    remove: z.array(trustedDirectoryPathSchema).max(100).optional(),
  })
  .strict()
  .refine(
    (mutation) => (mutation.add?.length ?? 0) + (mutation.remove?.length ?? 0) > 0,
    "At least one trusted directory change is required",
  );
export type TrustedDirectoryMutation = z.infer<typeof trustedDirectoryMutationSchema>;

export const filesystemAccessSchema = z.object({
  workspaceDirectory: trustedDirectoryPathSchema,
  /** Host-provided defaults, not editable through trusted-directory mutations. */
  includedDirectories: z.array(trustedDirectoryGrantSchema).optional(),
  trustedDirectories: z.array(trustedDirectoryGrantSchema).max(100),
});
export type FilesystemAccess = z.infer<typeof filesystemAccessSchema>;

export const localImageRequestSchema = z
  .object({
    path: z.string().min(1).max(4_096),
  })
  .strict();
export type LocalImageRequest = z.infer<typeof localImageRequestSchema>;

/**
 * The folder picker browses folder names anywhere the person can open, so they can choose one to
 * trust or open. Names only: it never reads files, and browsing grants nothing.
 */
export const MAX_FOLDER_BROWSE_ENTRIES = 2_000;
export const folderBrowseRequestSchema = z
  .object({ path: z.string().min(1).max(4_096).optional() })
  .strict();
export type FolderBrowseRequest = z.infer<typeof folderBrowseRequestSchema>;
export const folderBrowseResultSchema = z
  .object({
    path: z.string().min(1).max(4_096),
    parent: z.string().min(1).max(4_096).optional(),
    home: z.string().min(1).max(4_096),
    folders: z.array(z.object({ name: z.string().min(1).max(1_024), path: z.string().min(1).max(4_096) }).strict())
      .max(MAX_FOLDER_BROWSE_ENTRIES),
    truncated: z.boolean(),
  })
  .strict();
export type FolderBrowseResult = z.infer<typeof folderBrowseResultSchema>;
