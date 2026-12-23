import { z } from "zod";
import { trustedDirectoryPathSchema } from "./filesystem.js";

export const MAX_REVIEW_DIFF_CHARS = 4 * 1024 * 1024;
export const reviewModeSchema = z.enum([
  "uncommitted",
  "unstaged",
  "staged",
  "last_commit",
  "branch",
]);
export type ReviewMode = z.infer<typeof reviewModeSchema>;

export const reviewDiffRequestSchema = z
  .object({
    repoPath: trustedDirectoryPathSchema,
    mode: reviewModeSchema,
    baseRef: z.string().trim().min(1).max(1_024).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.mode === "branch" && !value.baseRef) {
      context.addIssue({
        code: "custom",
        path: ["baseRef"],
        message: "A base branch is required",
      });
    }
    if (value.mode !== "branch" && value.baseRef !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["baseRef"],
        message: "A base branch is only valid for branch comparison",
      });
    }
  });
export type ReviewDiffRequest = z.infer<typeof reviewDiffRequestSchema>;

export const reviewComparisonFileSchema = z
  .object({
    id: z.string().regex(/^[a-f\d]{64}$/),
    path: z.string().min(1).max(4_096),
    oldPath: z.string().min(1).max(4_096).nullable(),
    status: z.enum(["added", "modified", "deleted", "renamed", "copied", "type_changed"]),
    untracked: z.boolean(),
  })
  .strict();
export type ReviewComparisonFile = z.infer<typeof reviewComparisonFileSchema>;

export const reviewComparisonSchema = z
  .object({
    repoPath: trustedDirectoryPathSchema,
    branch: z.string().min(1).max(1_024),
    mode: reviewModeSchema,
    baseRef: z.string().min(1).max(1_024).nullable(),
    resolvedBaseRef: z.string().min(1).max(1_024).nullable(),
    head: z.string().regex(/^[a-f\d]{40,64}$/),
    revision: z.string().regex(/^[a-f\d]{64}$/),
    files: z.array(reviewComparisonFileSchema).max(50_000),
  })
  .strict();
export type ReviewComparison = z.infer<typeof reviewComparisonSchema>;

export const reviewPullRequestRequestSchema = z
  .object({ repoPath: trustedDirectoryPathSchema })
  .strict();
export type ReviewPullRequestRequest = z.infer<typeof reviewPullRequestRequestSchema>;

export const reviewPullRequestLinkSchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string().min(1),
    url: z.string().url(),
  })
  .strict();
export type ReviewPullRequestLink = z.infer<typeof reviewPullRequestLinkSchema>;

export const reviewPullRequestResultSchema = z
  .object({ pullRequest: reviewPullRequestLinkSchema.nullable() })
  .strict();
export type ReviewPullRequestResult = z.infer<typeof reviewPullRequestResultSchema>;

export const reviewFileDiffRequestSchema = z
  .object({
    repoPath: trustedDirectoryPathSchema,
    mode: reviewModeSchema,
    baseRef: z.string().trim().min(1).max(1_024).optional(),
    comparisonRevision: z.string().regex(/^[a-f\d]{64}$/),
    fileId: z.string().regex(/^[a-f\d]{64}$/),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.mode === "branch" && !value.baseRef) {
      context.addIssue({ code: "custom", path: ["baseRef"], message: "A base branch is required" });
    }
    if (value.mode !== "branch" && value.baseRef !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["baseRef"],
        message: "A base branch is only valid for branch comparison",
      });
    }
  });
export type ReviewFileDiffRequest = z.infer<typeof reviewFileDiffRequestSchema>;

export const reviewDiffSchema = z
  .object({
    repoPath: trustedDirectoryPathSchema,
    branch: z.string().min(1).max(1_024),
    mode: reviewModeSchema,
    baseRef: z.string().min(1).max(1_024).nullable(),
    resolvedBaseRef: z.string().min(1).max(1_024).nullable(),
    head: z.string().regex(/^[a-f\d]{40,64}$/),
    comparisonRevision: z.string().regex(/^[a-f\d]{64}$/),
    file: reviewComparisonFileSchema,
    revision: z.string().regex(/^[a-f\d]{64}$/),
    patch: z.string().max(MAX_REVIEW_DIFF_CHARS),
  })
  .strict();
export type ReviewDiff = z.infer<typeof reviewDiffSchema>;

export const reviewCommentStatusSchema = z.enum(["draft", "sent", "resolved"]);
export type ReviewCommentStatus = z.infer<typeof reviewCommentStatusSchema>;
export const reviewMessageAuthorSchema = z.enum(["user", "assistant"]);
export type ReviewMessageAuthor = z.infer<typeof reviewMessageAuthorSchema>;

const reviewMessageBodySchema = z.string().trim().min(1).max(10_000);
export const reviewMessageSchema = z.object({
  id: z.uuid(),
  threadId: z.uuid(),
  authorKind: reviewMessageAuthorSchema,
  authorLabel: z.string().trim().min(1).max(200).nullable(),
  modelProvider: z.string().trim().min(1).max(200).nullable(),
  modelId: z.string().trim().min(1).max(500).nullable(),
  body: reviewMessageBodySchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict();
export type ReviewMessage = z.infer<typeof reviewMessageSchema>;

const reviewCommentFields = {
  id: z.uuid(),
  sessionId: z.string().min(1).max(256).nullable(),
  repoPath: trustedDirectoryPathSchema,
  branch: z.string().min(1).max(1_024),
  filePath: z.string().min(1).max(4_096),
  side: z.enum(["old", "new"]),
  lineStart: z.number().int().positive(),
  lineEnd: z.number().int().positive(),
  quote: z.string().max(100_000),
  body: reviewMessageBodySchema,
  messages: z.array(reviewMessageSchema).min(1).max(500),
  status: reviewCommentStatusSchema,
  snapshotRevision: z.string().regex(/^[a-f\d]{64}$/),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
};
export const reviewCommentSchema = z
  .object(reviewCommentFields)
  .strict()
  .refine((comment) => comment.lineEnd >= comment.lineStart, {
    path: ["lineEnd"],
    message: "The ending line must not precede the starting line",
  })
  .refine((comment) => comment.messages[0]?.body === comment.body, {
    path: ["body"],
    message: "The discussion body must match its opening message",
  });
export type ReviewComment = z.infer<typeof reviewCommentSchema>;

export const reviewCommentListRequestSchema = z
  .object({
    repoPath: trustedDirectoryPathSchema,
    branch: reviewCommentFields.branch,
  })
  .strict();
export type ReviewCommentListRequest = z.infer<typeof reviewCommentListRequestSchema>;

export const reviewCommentCreateSchema = z
  .object({
    repoPath: reviewCommentFields.repoPath,
    branch: reviewCommentFields.branch,
    filePath: reviewCommentFields.filePath,
    side: reviewCommentFields.side,
    lineStart: reviewCommentFields.lineStart,
    lineEnd: reviewCommentFields.lineEnd,
    quote: reviewCommentFields.quote,
    body: reviewCommentFields.body,
    snapshotRevision: reviewCommentFields.snapshotRevision,
  })
  .strict()
  .refine((comment) => comment.lineEnd >= comment.lineStart, {
    path: ["lineEnd"],
    message: "The ending line must not precede the starting line",
  });
export type ReviewCommentCreate = z.infer<typeof reviewCommentCreateSchema>;

export const reviewMessageCreateSchema = z.object({
  body: reviewMessageBodySchema,
}).strict();
export type ReviewMessageCreate = z.infer<typeof reviewMessageCreateSchema>;

export const reviewCommentUpdateSchema = z
  .object({
    body: z.string().trim().min(1).max(10_000).optional(),
    status: reviewCommentStatusSchema.optional(),
  })
  .strict()
  .refine((value) => value.body !== undefined || value.status !== undefined, {
    message: "At least one review comment field is required",
  });
export type ReviewCommentUpdate = z.infer<typeof reviewCommentUpdateSchema>;

export const reviewCommentBatchStatusSchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(200),
    status: reviewCommentStatusSchema,
  })
  .strict();
export type ReviewCommentBatchStatus = z.infer<typeof reviewCommentBatchStatusSchema>;

export const reviewSetSendRequestSchema = z.object({
  repoPath: reviewCommentFields.repoPath,
  branch: reviewCommentFields.branch,
  ids: z.array(z.uuid()).min(1).max(200),
}).strict();
export type ReviewSetSendRequest = z.infer<typeof reviewSetSendRequestSchema>;

export const reviewSetSchema = z.object({
  id: z.uuid(),
  databasePath: trustedDirectoryPathSchema,
  threadIds: z.array(z.uuid()).min(1).max(200),
  createdAt: z.number().int().nonnegative(),
}).strict();
export type ReviewSet = z.infer<typeof reviewSetSchema>;

export const reviewCommentExportRequestSchema = z
  .object({
    repoPath: reviewCommentFields.repoPath,
    branch: reviewCommentFields.branch,
    ids: z.array(z.uuid()).min(1).max(200),
  })
  .strict();
export type ReviewCommentExportRequest = z.infer<typeof reviewCommentExportRequestSchema>;

export const reviewCommentExportSchema = z
  .object({ artifactPath: trustedDirectoryPathSchema })
  .strict();
export type ReviewCommentExport = z.infer<typeof reviewCommentExportSchema>;
