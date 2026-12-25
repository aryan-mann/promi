import { escapeMessageMarkup, type ReviewSet } from "@promi/protocol";

/** The instruction belongs to the reference, not to a fabricated line of human prose. */
export function formatReviewSetMessage(set: ReviewSet, repoPath: string): string {
  const path = escapeMessageMarkup(set.databasePath);
  const id = escapeMessageMarkup(set.id);
  const repo = escapeMessageMarkup(repoPath);
  return `<promi:review-set path="${path}" set="${id}" count="${set.threadIds.length}" repo="${repo}">Check this review set for the comments I added.</promi:review-set>`;
}
