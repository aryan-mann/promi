import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Releases and the installer both come from the upstream repository. */
export const RELEASE_REPOSITORY = "aryan-mann/promi";

/**
 * What this copy of Promi is. An installed release has RELEASE.json and lives in
 * `<install root>/current`; anything else is a source checkout.
 */
export function readInstallIdentity(bundleRoot) {
  const releasePath = join(bundleRoot, "RELEASE.json");
  if (existsSync(releasePath)) {
    const release = JSON.parse(readFileSync(releasePath, "utf8"));
    return {
      kind: "release",
      version: String(release.version),
      commit: typeof release.sourceCommit === "string" ? release.sourceCommit.slice(0, 7) : undefined,
      target: release.platform && release.architecture ? `${release.platform}-${release.architecture}` : undefined,
      installRoot: basename(bundleRoot) === "current" ? dirname(bundleRoot) : undefined,
    };
  }
  const packageJson = JSON.parse(readFileSync(join(bundleRoot, "package.json"), "utf8"));
  let commit;
  try {
    commit = execFileSync("git", ["-C", bundleRoot, "rev-parse", "--short=7", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() || undefined;
  } catch {
    commit = undefined;
  }
  return { kind: "source", version: String(packageJson.version), commit, target: undefined, installRoot: undefined };
}

/** One line, for example `Promi 1.0.1 (dce7aee, linux-x64)`. */
export function versionLine(identity) {
  const details = [identity.commit, identity.target, identity.kind === "source" ? "source checkout" : undefined]
    .filter(Boolean);
  return `Promi ${identity.version}${details.length > 0 ? ` (${details.join(", ")})` : ""}`;
}

/** Compares `1.2.3` style versions; a leading `v` is ignored. Returns -1, 0 or 1. */
export function compareVersions(left, right) {
  const parts = (value) => value.replace(/^v/, "").split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return 0;
}

/** The newest published release tag, such as `v1.0.1`, read with the user's gh login. */
export function latestReleaseTag(run = ghOutput) {
  const tag = run(["api", `repos/${RELEASE_REPOSITORY}/releases/latest`, "--jq", ".tag_name"]).trim();
  if (!/^v\d+\.\d+\.\d+/.test(tag)) throw new Error(`Could not read the latest Promi release (got "${tag}").`);
  return tag;
}

/** The current installer script, which `promi upgrade` runs exactly as a fresh install would. */
export function fetchInstaller(run = ghOutput) {
  // For testing an installer change before it reaches upstream.
  const local = process.env.PROMI_UPGRADE_INSTALLER?.trim();
  if (local) return readFileSync(local, "utf8");
  return run(["api", "-H", "Accept: application/vnd.github.raw", `repos/${RELEASE_REPOSITORY}/contents/scripts/install.sh`]);
}

function ghOutput(args) {
  try {
    return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
  } catch (error) {
    const detail = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : "";
    throw new Error(`gh ${args[0]} failed${detail ? `: ${detail}` : ""}. Check gh auth status.`);
  }
}
