import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import type { ReviewComment } from "@promi/protocol";

import { reviewRepositoryIdentity } from "./diff.js";

interface ExportReviewOptions {
  artifactsDir: string;
  home: string;
  repoPath: string;
  comments: readonly ReviewComment[];
  timestamp?: number;
}

/** Persist selected review comments as a user-facing Markdown checklist. */
export async function exportReviewComments({
  artifactsDir,
  home,
  repoPath: requestedRepoPath,
  comments,
  timestamp = Date.now(),
}: ExportReviewOptions): Promise<string> {
  if (comments.length === 0) throw new Error("Select at least one draft review comment");
  const identity = await reviewRepositoryIdentity(requestedRepoPath, home);
  if (comments.some((comment) => comment.repoPath !== identity.repoPath)) {
    throw new Error("Review comments must belong to the selected repository");
  }
  const directory = join(
    artifactsDir,
    "reviews",
    safePathSegment(identity.org),
    safePathSegment(identity.repo),
  );
  mkdirSync(directory, { recursive: true });
  const artifactPath = join(directory, `review_set_${String(timestamp)}.md`);
  writeFileSync(artifactPath, formatReview(identity.repoPath, comments), {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  return artifactPath;
}

export function formatReview(repoPath: string, comments: readonly ReviewComment[]): string {
  const items = comments.map((comment) => {
    const filePath = resolve(repoPath, comment.filePath);
    const repoRelative = relative(repoPath, filePath);
    if (repoRelative === ".." || repoRelative.startsWith(`..${sep}`) || isAbsolute(repoRelative)) {
      throw new Error("A review comment points outside the repository");
    }
    const lines = comment.lineStart === comment.lineEnd
      ? String(comment.lineStart)
      : `${String(comment.lineStart)}-${String(comment.lineEnd)}`;
    const body = comment.body.replace(/\r\n?/g, "\n").replace(/\n/g, "\n    ");
    return `- [ ] ${filePath}:${lines} -> ${body}`;
  });
  return `# User Review\n\n${items.join("\n")}\n`;
}

function safePathSegment(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!safe || safe === "." || safe === "..") throw new Error("Invalid repository identity");
  return safe;
}
