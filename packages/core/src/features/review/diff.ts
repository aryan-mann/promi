import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";

import {
  MAX_REVIEW_DIFF_CHARS,
  reviewComparisonSchema,
  reviewDiffSchema,
  type ReviewComparison,
  type ReviewComparisonFile,
  type ReviewDiff,
  type ReviewDiffRequest,
  type ReviewFileDiffRequest,
} from "@promi/protocol";

const GIT_TIMEOUT_MS = 30_000;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_FILE_PATCH_BYTES = MAX_REVIEW_DIFF_CHARS * 4 + 1024 * 1024;
const MAX_GIT_ERROR_BYTES = 64 * 1024;
const MAX_UNTRACKED_FILES = 10_000;
// A reviewed repository is not trusted: its config must not run fsmonitor programs or hooks.
const GIT_PREFIX = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "color.ui=false",
  "-c",
  "diff.external=",
  "-c",
  "core.quotepath=false",
] as const;
const DIFF_FLAGS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--find-renames",
  "--unified=3",
] as const;
const NAME_STATUS_FLAGS = [
  "--name-status",
  "-z",
  "--find-renames",
  "--no-ext-diff",
  "--no-textconv",
] as const;

interface ResolvedComparison {
  request: ReviewDiffRequest;
  repoPath: string;
  branch: string;
  head: string;
  resolvedBaseRef: string | null;
  resolvedBaseCommit: string | null;
}

export interface ReviewPullRequestIdentity {
  repoPath: string;
  branch: string;
  remoteName: string;
  remoteUrl: string;
}

/** Resolve the current branch and its Git remote without exposing repository config to the renderer. */
export async function readReviewPullRequestIdentity(
  requestedPath: string,
  home: string,
): Promise<ReviewPullRequestIdentity> {
  const requested = canonicalReviewDirectory(requestedPath, home);
  const rootOutput = await runGit(requested, ["rev-parse", "--show-toplevel"]);
  const repoPath = canonicalReviewDirectory(rootOutput.trim(), home);
  const branch = (await runGit(repoPath, ["symbolic-ref", "--quiet", "--short", "HEAD"], [0, 1])).trim();
  if (!branch) throw new Error("The review checkout is detached and has no pull request branch");
  const configuredRemote = (await runGit(
    repoPath,
    ["config", "--get", `branch.${branch}.remote`],
    [0, 1],
  )).trim();
  const remoteName = configuredRemote && configuredRemote !== "." ? configuredRemote : "origin";
  const remoteUrl = (await runGit(repoPath, ["remote", "get-url", remoteName])).trim();
  if (!remoteUrl) throw new Error(`Git remote ${remoteName} has no URL`);
  return { repoPath, branch, remoteName, remoteUrl };
}

/** Return the compact changed-file manifest without materializing the aggregate patch. */
export async function readReviewComparison(
  request: ReviewDiffRequest,
  home: string,
): Promise<ReviewComparison> {
  const comparison = await resolveComparison(request, home);
  const trackedOutput = await trackedManifest(comparison);
  const files = parseNameStatus(trackedOutput);
  let untrackedOutput = "";
  if (request.mode === "uncommitted") {
    untrackedOutput = await runGit(
      comparison.repoPath,
      ["ls-files", "--others", "--exclude-standard", "-z"],
      [0],
      MAX_MANIFEST_BYTES,
    );
    const untrackedPaths = untrackedOutput.split("\0").filter(Boolean);
    if (untrackedPaths.length > MAX_UNTRACKED_FILES) {
      throw new Error(`This change has more than ${String(MAX_UNTRACKED_FILES)} untracked files`);
    }
    files.push(...untrackedPaths.map((path) => comparisonFile("A", path, undefined, true)));
  }
  if (files.length > 50_000) throw new Error("This comparison has too many changed files");

  const revision = createHash("sha256")
    .update(comparison.repoPath)
    .update("\0")
    .update(request.mode)
    .update("\0")
    .update(request.baseRef ?? "")
    .update("\0")
    .update(comparison.resolvedBaseRef ?? "")
    .update("\0")
    .update(comparison.head)
    .update("\0")
    .update(trackedOutput)
    .update("\0")
    .update(untrackedOutput)
    .digest("hex");

  return reviewComparisonSchema.parse({
    repoPath: comparison.repoPath,
    branch: comparison.branch,
    mode: request.mode,
    baseRef: request.baseRef ?? null,
    resolvedBaseRef: comparison.resolvedBaseRef,
    head: comparison.head,
    revision,
    files,
  });
}

/** Materialize one selected file patch from a previously loaded comparison manifest. */
export async function readReviewFileDiff(
  request: ReviewFileDiffRequest,
  home: string,
): Promise<ReviewDiff> {
  const comparisonRequest = reviewRequestFromFileRequest(request);
  const manifest = await readReviewComparison(comparisonRequest, home);
  if (manifest.revision !== request.comparisonRevision) {
    throw new Error("These changes moved since they were loaded. Refresh the review and try again.");
  }
  const file = manifest.files.find((candidate) => candidate.id === request.fileId);
  if (!file) throw new Error("This changed file is no longer in the comparison");
  const resolved = await resolveComparison(comparisonRequest, home);
  const patch = file.untracked
    ? await runGit(
        resolved.repoPath,
        ["diff", ...DIFF_FLAGS, "--no-index", "--", "/dev/null", file.path],
        [0, 1],
        MAX_FILE_PATCH_BYTES,
      )
    : await trackedFileDiff(resolved, file);
  if (patch.length > MAX_REVIEW_DIFF_CHARS) {
    throw new Error("This file is too large to display in the review");
  }
  const revision = createHash("sha256")
    .update(manifest.revision)
    .update("\0")
    .update(file.id)
    .update("\0")
    .update(patch)
    .digest("hex");
  return reviewDiffSchema.parse({
    repoPath: manifest.repoPath,
    branch: manifest.branch,
    mode: manifest.mode,
    baseRef: manifest.baseRef,
    resolvedBaseRef: manifest.resolvedBaseRef,
    head: manifest.head,
    comparisonRevision: manifest.revision,
    file,
    revision,
    patch,
  });
}

async function resolveComparison(
  request: ReviewDiffRequest,
  home: string,
): Promise<ResolvedComparison> {
  const requestedPath = canonicalReviewDirectory(request.repoPath, home);
  const rootOutput = await runGit(requestedPath, ["rev-parse", "--show-toplevel"]);
  const repoPath = canonicalReviewDirectory(rootOutput.trim(), home);
  const head = (await runGit(repoPath, ["rev-parse", "HEAD"])).trim();
  const namedBranch = (await runGit(
    repoPath,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    [0, 1],
  )).trim();
  const branch = namedBranch || `detached:${head}`;
  if (request.mode !== "branch") {
    return { request, repoPath, branch, head, resolvedBaseRef: null, resolvedBaseCommit: null };
  }
  if (!request.baseRef) throw new Error("A base branch is required");
  const resolved = await resolveBaseRef(repoPath, request.baseRef);
  return {
    request,
    repoPath,
    branch,
    head,
    resolvedBaseRef: resolved.ref,
    resolvedBaseCommit: resolved.commit,
  };
}

async function resolveBaseRef(
  repoPath: string,
  requested: string,
): Promise<{ ref: string; commit: string }> {
  const candidates: string[] = [];
  if (!requested.includes("/") && !requested.startsWith("refs/")) {
    const branch = (await runGit(
      repoPath,
      ["symbolic-ref", "--quiet", "--short", "HEAD"],
      [0, 1],
    )).trim();
    const branchRemote = branch
      ? (await runGit(repoPath, ["config", "--get", `branch.${branch}.remote`], [0, 1])).trim()
      : "";
    if (branchRemote && branchRemote !== ".") candidates.push(`${branchRemote}/${requested}`);
    candidates.push(`origin/${requested}`);
  }
  candidates.push(requested);

  for (const ref of [...new Set(candidates)]) {
    const commit = (await runGit(
      repoPath,
      ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
      [0, 128],
    )).trim();
    if (/^[a-f\d]{40,64}$/.test(commit)) return { ref, commit };
  }
  throw new Error(`Unknown base ref: ${requested}`);
}

async function trackedManifest(comparison: ResolvedComparison): Promise<string> {
  const { mode } = comparison.request;
  if (mode === "last_commit") {
    return runGit(
      comparison.repoPath,
      ["diff-tree", "--root", "--no-commit-id", "-r", ...NAME_STATUS_FLAGS, "HEAD", "--"],
      [0],
      MAX_MANIFEST_BYTES,
    );
  }
  return runGit(
    comparison.repoPath,
    ["diff", ...NAME_STATUS_FLAGS, ...comparisonArguments(comparison), "--"],
    [0],
    MAX_MANIFEST_BYTES,
  );
}

async function trackedFileDiff(
  comparison: ResolvedComparison,
  file: ReviewComparisonFile,
): Promise<string> {
  const paths = [...new Set([file.oldPath, file.path].filter((path): path is string => Boolean(path)))];
  if (comparison.request.mode === "last_commit") {
    return runGit(
      comparison.repoPath,
      ["show", ...DIFF_FLAGS, "--format=", "HEAD", "--", ...paths],
      [0],
      MAX_FILE_PATCH_BYTES,
    );
  }
  return runGit(
    comparison.repoPath,
    ["diff", ...DIFF_FLAGS, ...comparisonArguments(comparison), "--", ...paths],
    [0],
    MAX_FILE_PATCH_BYTES,
  );
}

function comparisonArguments(comparison: ResolvedComparison): string[] {
  switch (comparison.request.mode) {
    case "unstaged":
      return [];
    case "staged":
      return ["--cached", "HEAD"];
    case "branch":
      if (!comparison.resolvedBaseCommit) throw new Error("A resolved base branch is required");
      return [`${comparison.resolvedBaseCommit}...${comparison.head}`];
    case "uncommitted":
      return ["HEAD"];
    case "last_commit":
      return [];
  }
}

function parseNameStatus(output: string): ReviewComparisonFile[] {
  const fields = output.split("\0");
  const files: ReviewComparisonFile[] = [];
  for (let index = 0; index < fields.length;) {
    const code = fields[index++];
    if (!code) continue;
    if (code.startsWith("R") || code.startsWith("C")) {
      const oldPath = fields[index++];
      const path = fields[index++];
      if (oldPath && path) files.push(comparisonFile(code, path, oldPath, false));
      continue;
    }
    const path = fields[index++];
    if (path) files.push(comparisonFile(code, path, undefined, false));
  }
  return files;
}

function comparisonFile(
  code: string,
  path: string,
  oldPath: string | undefined,
  untracked: boolean,
): ReviewComparisonFile {
  const letter = code[0] ?? "M";
  const status: ReviewComparisonFile["status"] = letter === "A"
    ? "added"
    : letter === "D"
      ? "deleted"
      : letter === "R"
        ? "renamed"
        : letter === "C"
          ? "copied"
          : letter === "T"
            ? "type_changed"
            : "modified";
  return {
    id: createHash("sha256")
      .update(code)
      .update("\0")
      .update(oldPath ?? "")
      .update("\0")
      .update(path)
      .update("\0")
      .update(untracked ? "untracked" : "tracked")
      .digest("hex"),
    path,
    oldPath: oldPath ?? null,
    status,
    untracked,
  };
}

function reviewRequestFromFileRequest(request: ReviewFileDiffRequest): ReviewDiffRequest {
  return {
    repoPath: request.repoPath,
    mode: request.mode,
    ...(request.baseRef ? { baseRef: request.baseRef } : {}),
  };
}

export interface ReviewRepositoryIdentity {
  repoPath: string;
  org: string;
  repo: string;
}

/** Resolve the local repository and derive an artifact identity from its origin when available. */
export async function reviewRepositoryIdentity(
  input: string,
  home: string,
): Promise<ReviewRepositoryIdentity> {
  const requestedPath = canonicalReviewDirectory(input, home);
  const root = (await runGit(requestedPath, ["rev-parse", "--show-toplevel"])).trim();
  const repoPath = canonicalReviewDirectory(root, home);
  const origin = (await runGit(repoPath, ["config", "--get", "remote.origin.url"], [0, 1])).trim();
  const remoteIdentity = parseRemoteIdentity(origin);
  return remoteIdentity
    ? { repoPath, ...remoteIdentity }
    : { repoPath, org: basename(dirname(repoPath)), repo: basename(repoPath) };
}

/** Expand a leading tilde and canonicalize a human-selected local directory. */
export function canonicalReviewDirectory(input: string, home: string): string {
  const trimmed = input.trim();
  const expanded = trimmed === "~"
    ? home
    : /^~[\\/]/.test(trimmed)
      ? resolve(home, trimmed.slice(2))
      : trimmed;
  if (!isAbsolute(expanded)) throw new Error("Enter an absolute repository path");
  let canonical: string;
  try {
    canonical = realpathSync(resolve(expanded));
  } catch {
    throw new Error(`Directory does not exist: ${input}`);
  }
  if (!statSync(canonical).isDirectory()) throw new Error(`Path is not a directory: ${input}`);
  return canonical;
}

function runGit(
  cwd: string,
  args: readonly string[],
  acceptedExitCodes: readonly number[] = [0],
  maxOutputBytes = MAX_FILE_PATCH_BYTES,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", [...GIT_PREFIX, "-C", cwd, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    const finishError = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(error);
    };
    const timer = setTimeout(() => {
      finishError(new Error("Git took too long while loading this review"));
    }, GIT_TIMEOUT_MS);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > maxOutputBytes) {
        finishError(new Error("This file is too large to display in the review"));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= MAX_GIT_ERROR_BYTES) return;
      stderrBytes += chunk.byteLength;
      stderr.push(chunk.subarray(0, MAX_GIT_ERROR_BYTES - (stderrBytes - chunk.byteLength)));
    });
    child.on("error", (error) => finishError(error));
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const exitCode = code ?? -1;
      if (!acceptedExitCodes.includes(exitCode)) {
        const message = Buffer.concat(stderr).toString("utf8").trim()
          || `Git exited with status ${String(exitCode)}`;
        reject(new Error(message.replace(/^fatal:\s*/i, "")));
        return;
      }
      resolvePromise(Buffer.concat(stdout).toString("utf8"));
    });
  });
}

function parseRemoteIdentity(remote: string): { org: string; repo: string } | undefined {
  if (!remote) return undefined;
  let path = remote;
  try {
    path = new URL(remote).pathname;
  } catch {
    const scpPath = /^[^@\s]+@[^:\s]+:(.+)$/.exec(remote)?.[1];
    if (scpPath) path = scpPath;
  }
  const parts = path.replace(/\.git$/i, "").split("/").filter(Boolean);
  const repo = parts.at(-1);
  const org = parts.at(-2);
  return org && repo ? { org, repo } : undefined;
}
