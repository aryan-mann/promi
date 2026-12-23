import {
  reviewPullRequestResultSchema,
  type ReviewPullRequestResult,
} from "@promi/protocol";
import { z } from "zod";

import { readReviewPullRequestIdentity } from "./diff.js";

const githubApiErrorSchema = z.object({ message: z.string() }).passthrough();
const githubApiPullRequestLinkSchema = z.object({
  number: z.number().int().positive(),
  title: z.string().min(1),
  html_url: z.string().url(),
  base: z.object({ ref: z.string() }),
}).passthrough();

export async function findGithubPullRequestForReview(
  repoPath: string,
  home: string,
  options: { token?: string; fetch?: typeof fetch } = {},
): Promise<ReviewPullRequestResult> {
  const identity = await readReviewPullRequestIdentity(repoPath, home);
  const repo = githubRepoFromRemote(identity.remoteUrl);
  if (!repo) throw new Error(`Git remote ${identity.remoteName} is not a github.com repository`);
  const [owner] = repo.split("/");
  if (!owner) throw new Error("GitHub repository owner is missing");

  const url = new URL(`https://api.github.com/repos/${encodeRepo(repo)}/pulls`);
  url.searchParams.set("state", "open");
  url.searchParams.set("head", `${owner}:${identity.branch}`);
  url.searchParams.set("per_page", "20");
  const response = await (options.fetch ?? fetch)(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "Promi",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  const value: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = githubApiErrorSchema.safeParse(value);
    const detail = parsed.success ? `: ${parsed.data.message}` : "";
    throw new Error(`GitHub request failed (${String(response.status)})${detail}`);
  }
  const pullRequests = z.array(githubApiPullRequestLinkSchema).parse(value);
  const pullRequest = pullRequests.find((candidate) => candidate.base.ref === "main")
    ?? pullRequests[0];
  return reviewPullRequestResultSchema.parse({
    pullRequest: pullRequest
      ? { number: pullRequest.number, title: pullRequest.title, url: pullRequest.html_url }
      : null,
  });
}

function githubRepoFromRemote(remoteUrl: string): string | undefined {
  const scpMatch = /^git@github\.com:([^/\s]+\/[^/\s]+?)(?:\.git)?$/u.exec(remoteUrl);
  if (scpMatch?.[1]) return scpMatch[1];
  try {
    const url = new URL(remoteUrl);
    if (url.hostname.toLowerCase() !== "github.com") return undefined;
    const path = url.pathname.replace(/^\/+|\/+$/gu, "").replace(/\.git$/u, "");
    return /^[^/\s]+\/[^/\s]+$/u.test(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

function encodeRepo(repo: string): string {
  return repo.split("/").map(encodeURIComponent).join("/");
}
