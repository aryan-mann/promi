import {
  getReviewComparison,
  getReviewFileDiff,
  getReviewPullRequest,
  listReviewComments,
} from "@promi/client";
import type {
  CoreConnection,
  ReviewDiffRequest,
  ReviewFileDiffRequest,
} from "@promi/protocol";
import { queryOptions, skipToken } from "@tanstack/react-query";

export function reviewComparisonKey(
  connection: CoreConnection,
  sessionId: string,
  request: ReviewDiffRequest,
) {
  return [
    "core",
    connection.httpOrigin,
    "session",
    sessionId,
    "review-comparison",
    request.repoPath,
    request.mode,
    request.baseRef ?? "",
  ] as const;
}

export function reviewComparisonOptions(
  connection: CoreConnection | undefined,
  sessionId: string,
  request: ReviewDiffRequest | undefined,
) {
  return queryOptions({
    queryKey: connection && request
      ? reviewComparisonKey(connection, sessionId, request)
      : ["core", "pending", "session", sessionId, "review-comparison"] as const,
    queryFn: connection && request
      ? ({ signal }) => getReviewComparison(connection, sessionId, request, signal)
      : skipToken,
  });
}

export function reviewPullRequestOptions(
  connection: CoreConnection | undefined,
  sessionId: string,
  repoPath: string | undefined,
) {
  return queryOptions({
    queryKey: connection && repoPath
      ? ["core", connection.httpOrigin, "session", sessionId, "review-pull-request", repoPath] as const
      : ["core", "pending", "session", sessionId, "review-pull-request"] as const,
    queryFn: connection && repoPath
      ? ({ signal }) => getReviewPullRequest(connection, sessionId, { repoPath }, signal)
      : skipToken,
    staleTime: 60_000,
  });
}

export function reviewFileDiffOptions(
  connection: CoreConnection | undefined,
  sessionId: string,
  request: ReviewFileDiffRequest | undefined,
) {
  return queryOptions({
    queryKey: connection && request
      ? [
          "core",
          connection.httpOrigin,
          "session",
          sessionId,
          "review-file-diff",
          request.comparisonRevision,
          request.fileId,
        ] as const
      : ["core", "pending", "session", sessionId, "review-file-diff"] as const,
    queryFn: connection && request
      ? ({ signal }) => getReviewFileDiff(connection, sessionId, request, signal)
      : skipToken,
  });
}

export function reviewCommentsKey(
  connection: CoreConnection,
  sessionId: string,
  repoPath: string,
  branch: string,
) {
  return [
    "core",
    connection.httpOrigin,
    "session",
    sessionId,
    "review-comments",
    repoPath,
    branch,
  ] as const;
}

export function reviewCommentsOptions(
  connection: CoreConnection | undefined,
  sessionId: string,
  repoPath: string | undefined,
  branch: string | undefined,
) {
  return queryOptions({
    queryKey: connection && repoPath && branch
      ? reviewCommentsKey(connection, sessionId, repoPath, branch)
      : ["core", "pending", "session", sessionId, "review-comments", repoPath ?? "", branch ?? ""] as const,
    queryFn: connection && repoPath && branch
      ? ({ signal }) => listReviewComments(connection, sessionId, repoPath, branch, signal)
      : skipToken,
    // Assistants may update the intentionally shared SQLite database directly. Poll only while
    // this review is mounted so those writes become visible without a second change protocol.
    refetchInterval: 1_000,
  });
}
