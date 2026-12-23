import type { ReviewComment } from "@promi/protocol";

/** Format draft review comments for pasting into chat, an issue, or another editor. */
export function formatReviewCommentsForClipboard(
  repoPath: string,
  comments: readonly ReviewComment[],
): string {
  const root = repoPath.replace(/[\\/]+$/u, "");
  const separator = repoPath.includes("\\") ? "\\" : "/";
  const items = comments.map((comment) => {
    const relativePath = comment.filePath.replace(/^[\\/]+/u, "");
    const lines = comment.lineStart === comment.lineEnd
      ? String(comment.lineStart)
      : `${String(comment.lineStart)}-${String(comment.lineEnd)}`;
    const body = comment.body.replace(/\r\n?/gu, "\n").replace(/\n/gu, "\n    ");
    return `- [ ] ${root}${separator}${relativePath}:${lines} -> ${body}`;
  });
  return `# User Review\n\n${items.join("\n")}\n`;
}
