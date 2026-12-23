import type { ReviewComment } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { formatReviewCommentsForClipboard } from "./review-clipboard.js";

describe("review clipboard", () => {
  it("formats absolute line references and indents multiline comments", () => {
    expect(formatReviewCommentsForClipboard("/work/acme/repo", [
      comment({ filePath: "src/one.ts", lineStart: 12, lineEnd: 12, body: "First note" }),
      comment({ filePath: "src/two.ts", lineStart: 20, lineEnd: 22, body: "Line one\nLine two" }),
    ])).toBe([
      "# User Review",
      "",
      "- [ ] /work/acme/repo/src/one.ts:12 -> First note",
      "- [ ] /work/acme/repo/src/two.ts:20-22 -> Line one",
      "    Line two",
      "",
    ].join("\n"));
  });
});

function comment(
  overrides: Pick<ReviewComment, "filePath" | "lineStart" | "lineEnd" | "body">,
): ReviewComment {
  const id = crypto.randomUUID();
  return {
    id,
    sessionId: "chat-1",
    repoPath: "/work/acme/repo",
    branch: "feature/review",
    side: "new",
    quote: "const value = true;",
    status: "draft",
    snapshotRevision: "a".repeat(64),
    createdAt: 1,
    updatedAt: 1,
    messages: [{
      id: crypto.randomUUID(),
      threadId: id,
      authorKind: "user",
      authorLabel: "You",
      modelProvider: null,
      modelId: null,
      body: overrides.body,
      createdAt: 1,
      updatedAt: 1,
    }],
    ...overrides,
  };
}
