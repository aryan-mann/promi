import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { findGithubPullRequestForReview } from "../src/features/review/github-pull-request.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("review pull request lookup", () => {
  it("finds the current branch pull request without returning credentials", async () => {
    const home = mkdtempSync(join(tmpdir(), "prom-review-pr-"));
    roots.push(home);
    const repo = join(home, "review");
    mkdirSync(repo);
    git(repo, "init", "-b", "ari-feature");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(join(repo, "file.txt"), "content\n");
    git(repo, "add", "file.txt");
    git(repo, "commit", "-m", "initial");
    git(repo, "remote", "add", "origin", "git@github.com:example-org/sample-repo.git");

    const fetchImplementation = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe("/repos/example-org/sample-repo/pulls");
      expect(url.searchParams.get("head")).toBe("example-org:ari-feature");
      expect(init?.headers).toMatchObject({ Authorization: "Bearer secret-token" });
      return new Response(JSON.stringify([{
        number: 85,
        title: "Improve evaluation runner",
        html_url: "https://github.com/example-org/sample-repo/pull/85",
        base: { ref: "main" },
      }]), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const result = await findGithubPullRequestForReview(repo, home, {
      token: "secret-token",
      fetch: fetchImplementation as typeof fetch,
    });

    expect(result).toEqual({
      pullRequest: {
        number: 85,
        title: "Improve evaluation runner",
        url: "https://github.com/example-org/sample-repo/pull/85",
      },
    });
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });
});

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
}
