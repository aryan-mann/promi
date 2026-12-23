import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppPaths, requiredDirectories } from "@promi/config";
import { afterEach, describe, expect, it } from "vitest";

import {
  readReviewComparison,
  readReviewFileDiff,
} from "../src/features/review/diff.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("review diff", () => {
  it("expands a home-relative path and reads changes outside chat trust", async () => {
    const home = mkdtempSync(join(tmpdir(), "prom-review-"));
    roots.push(home);
    const paths = createAppPaths({ home, env: {} });
    for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
    const repo = join(home, "trees", "example");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(join(repo, "tracked.txt"), "before\n");
    git(repo, "add", "tracked.txt");
    git(repo, "commit", "-m", "initial");

    writeFileSync(join(repo, "tracked.txt"), "after\n");
    writeFileSync(join(repo, "untracked.txt"), "new file\n");
    const request = { repoPath: "~/trees/example", mode: "uncommitted" as const };
    const comparison = await readReviewComparison(request, home);

    expect(comparison.repoPath).toBe(repo);
    expect(comparison.branch).toBe("main");
    expect(comparison.mode).toBe("uncommitted");
    expect(comparison.files.map((file) => file.path)).toEqual([
      "tracked.txt",
      "untracked.txt",
    ]);
    const tracked = comparison.files.find((file) => file.path === "tracked.txt");
    const untracked = comparison.files.find((file) => file.path === "untracked.txt");
    if (!tracked || !untracked) throw new Error("Expected tracked and untracked files");
    const trackedDiff = await readReviewFileDiff({
      ...request,
      comparisonRevision: comparison.revision,
      fileId: tracked.id,
    }, home);
    const untrackedDiff = await readReviewFileDiff({
      ...request,
      comparisonRevision: comparison.revision,
      fileId: untracked.id,
    }, home);
    expect(trackedDiff.branch).toBe("main");
    expect(trackedDiff.patch).toContain("-before");
    expect(trackedDiff.patch).toContain("+after");
    expect(untrackedDiff.patch).toContain("+new file");
    expect(trackedDiff.revision).toMatch(/^[a-f\d]{64}$/);
  });

  it("loads a large comparison manifest and isolates an oversized file", async () => {
    const home = mkdtempSync(join(tmpdir(), "prom-review-"));
    roots.push(home);
    const repo = join(home, "large");
    mkdirSync(repo);
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(join(repo, "huge.txt"), `before\n${"a".repeat(5 * 1024 * 1024)}\n`);
    writeFileSync(join(repo, "small.txt"), "before\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "initial");
    writeFileSync(join(repo, "huge.txt"), `after\n${"b".repeat(5 * 1024 * 1024)}\n`);
    writeFileSync(join(repo, "small.txt"), "after\n");

    const request = { repoPath: repo, mode: "uncommitted" as const };
    const comparison = await readReviewComparison(request, home);
    expect(comparison.files.map((file) => file.path)).toEqual(["huge.txt", "small.txt"]);
    const small = comparison.files.find((file) => file.path === "small.txt");
    const huge = comparison.files.find((file) => file.path === "huge.txt");
    if (!small || !huge) throw new Error("Expected both changed files");
    await expect(readReviewFileDiff({
      ...request,
      comparisonRevision: comparison.revision,
      fileId: small.id,
    }, home)).resolves.toMatchObject({ file: { path: "small.txt" } });
    await expect(readReviewFileDiff({
      ...request,
      comparisonRevision: comparison.revision,
      fileId: huge.id,
    }, home)).rejects.toThrow("too large");
  });

  it("never runs programs named by the reviewed repository's own config", async () => {
    const home = mkdtempSync(join(tmpdir(), "prom-review-"));
    roots.push(home);
    const repo = join(home, "untrusted");
    mkdirSync(repo);
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(join(repo, "tracked.txt"), "before\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "initial");
    const marker = join(home, "ran");
    const program = join(home, "fsmonitor.sh");
    writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    git(repo, "config", "core.fsmonitor", program);
    writeFileSync(join(repo, "tracked.txt"), "after\n");

    const comparison = await readReviewComparison({ repoPath: repo, mode: "uncommitted" }, home);

    expect(comparison.files.map((file) => file.path)).toEqual(["tracked.txt"]);
    expect(existsSync(marker)).toBe(false);
  });

  it("shows the changes introduced by the last commit", async () => {
    const home = mkdtempSync(join(tmpdir(), "prom-review-"));
    roots.push(home);
    const repo = join(home, "example");
    mkdirSync(repo);
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(join(repo, "file.txt"), "before\n");
    git(repo, "add", "file.txt");
    git(repo, "commit", "-m", "initial");
    writeFileSync(join(repo, "file.txt"), "after\n");
    git(repo, "commit", "-am", "change");

    const request = { repoPath: repo, mode: "last_commit" as const };
    const comparison = await readReviewComparison(request, home);
    const file = comparison.files[0];
    if (!file) throw new Error("Expected a changed file");
    const diff = await readReviewFileDiff({
      ...request,
      comparisonRevision: comparison.revision,
      fileId: file.id,
    }, home);

    expect(diff.mode).toBe("last_commit");
    expect(diff.patch).toContain("-before");
    expect(diff.patch).toContain("+after");
  });

  it("compares the current branch against an explicit base ref", async () => {
    const home = mkdtempSync(join(tmpdir(), "prom-review-"));
    roots.push(home);
    const paths = createAppPaths({ home, env: {} });
    for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
    const repo = join(paths.workspaceDir, "example");
    mkdirSync(repo);
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(join(repo, "file.txt"), "base\n");
    git(repo, "add", "file.txt");
    git(repo, "commit", "-m", "base");
    git(repo, "switch", "-c", "feature");
    writeFileSync(join(repo, "file.txt"), "feature\n");
    git(repo, "commit", "-am", "feature");

    // Simulate main advancing after the feature branch diverged. A PR comparison
    // must not include changes that only landed on main.
    git(repo, "switch", "main");
    writeFileSync(join(repo, "upstream-only.txt"), "someone else's change\n");
    git(repo, "add", "upstream-only.txt");
    git(repo, "commit", "-m", "advance main");
    git(repo, "switch", "feature");

    git(repo, "remote", "add", "origin", repo);
    git(repo, "fetch", "origin", "main:refs/remotes/origin/main");
    const request = { repoPath: repo, mode: "branch" as const, baseRef: "main" };
    const comparison = await readReviewComparison(request, home);
    expect(comparison.files.map((file) => file.path)).toEqual(["file.txt"]);
    const file = comparison.files[0];
    if (!file) throw new Error("Expected a changed file");
    const diff = await readReviewFileDiff({
      ...request,
      comparisonRevision: comparison.revision,
      fileId: file.id,
    }, home);

    expect(diff.baseRef).toBe("main");
    expect(diff.resolvedBaseRef).toBe("origin/main");
    expect(diff.patch).toContain("-base");
    expect(diff.patch).toContain("+feature");
  });
});

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
}
