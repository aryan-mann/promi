import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ReviewComment } from "@promi/protocol";
import { afterEach, describe, expect, it } from "vitest";

import { exportReviewComments } from "../src/features/review/export.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("review export", () => {
  it("writes an absolute-path checklist under the origin organization and repository", async () => {
    const home = mkdtempSync(join(tmpdir(), "prom-review-export-"));
    roots.push(home);
    const repoPath = join(home, "worktree");
    const artifactsDir = join(home, ".agents", "artifacts");
    mkdirSync(repoPath);
    git(repoPath, "init", "-b", "main");
    git(repoPath, "remote", "add", "origin", "git@github.com:example-org/sample-project.git");
    writeFileSync(join(repoPath, "one.ts"), "one\n");

    const artifactPath = await exportReviewComments({
      artifactsDir,
      home,
      repoPath,
      timestamp: 1_788_374_827_000,
      comments: [comment(repoPath, {
        filePath: "one.ts",
        lineStart: 12,
        lineEnd: 12,
        body: "Handle this case.",
      }), comment(repoPath, {
        filePath: "nested/two.ts",
        lineStart: 20,
        lineEnd: 22,
        body: "Keep this visible.\nAdd a regression test.",
      })],
    });

    expect(artifactPath).toBe(join(
      artifactsDir,
      "reviews",
      "example-org",
      "sample-project",
      "review_set_1788374827000.md",
    ));
    expect(readFileSync(artifactPath, "utf8")).toBe(`# User Review

- [ ] ${join(repoPath, "one.ts")}:12 -> Handle this case.
- [ ] ${join(repoPath, "nested/two.ts")}:20-22 -> Keep this visible.
    Add a regression test.
`);
  });
});

function comment(
  repoPath: string,
  values: Pick<ReviewComment, "filePath" | "lineStart" | "lineEnd" | "body">,
): ReviewComment {
  const id = crypto.randomUUID();
  return {
    id,
    sessionId: "chat-1",
    repoPath,
    branch: "feature/review",
    side: "new",
    quote: "",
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
      body: values.body,
      createdAt: 1,
      updatedAt: 1,
    }],
    ...values,
  };
}

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
}
