#!/usr/bin/env node

import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { macAssets } from "../apps/desktop/scripts/mac-update.mjs";
import { assertReleaseIdentity, lockfileHash } from "./package-cli-assembly.mjs";

const TARGET_REPOSITORY = "aryan-mann/promi";
const TARGET_BRANCH = "main";

export async function publishNativeRelease(options = {}) {
  const repositoryRoot = options.repositoryRoot
    ? resolve(options.repositoryRoot)
    : resolve(import.meta.dirname, "..");
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const architecture = options.architecture ?? process.arch;
  const log = options.log ?? ((message) => process.stdout.write(`${message}\n`));

  run("gh", ["auth", "status", "--hostname", "github.com"], { env, stdio: "inherit" });
  const packageJson = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
  const version = typeof packageJson.version === "string" ? packageJson.version.trim() : "";
  const tag = releaseTag(version);
  const sourceCommit = releaseSourceCommit(repositoryRoot, env);
  let release = releaseInfo(tag, env);
  const tagCommit = remoteTagCommit(tag, env);
  if (release && !tagCommit) throw new Error(`${tag} has a release but no Git tag.`);
  // Lock the version to the actual Git revision, regardless of commit-message wording.
  if (tagCommit && tagCommit !== sourceCommit) {
    throw new Error(
      `${tag} identifies a different source revision. Use a new version; existing releases cannot mix checkout revisions.`,
    );
  }
  const targetCommit = remoteBranchCommit(env);
  if (targetCommit !== sourceCommit) {
    throw new Error(`The release target ${TARGET_REPOSITORY}/${TARGET_BRANCH} does not match checkout ${sourceCommit}.`);
  }

  // Every platform's archive must record this exact source revision and dependency lock.
  const identity = { version, sourceCommit, sourceDirty: false, lockfileSha256: lockfileHash(repositoryRoot) };
  const cliNames = releaseAssetNames(platform, architecture);
  const assetPairs = [{
    ...cliNames,
    identity: { ...identity, platform, architecture },
    build: () => buildNativePackage(
      repositoryRoot,
      platform,
      architecture,
      cliNames.archiveName,
      cliNames.checksumName,
      { ...env, PROMI_RELEASE_SOURCE_COMMIT: sourceCommit },
      { ...identity, platform, architecture },
    ),
  }];
  if (platform === "darwin") {
    const desktopPackage = JSON.parse(
      readFileSync(join(repositoryRoot, "apps/desktop/package.json"), "utf8"),
    );
    if (desktopPackage.version !== version) {
      throw new Error("Root and desktop package versions must match before publishing a DMG.");
    }
    const dmgNames = electronReleaseAssetNames(version, architecture);
    const { zip, feed } = macAssets(version, architecture);
    const updates = [zip, zip + ".sha256", feed];
    if (release?.assets.some(asset => updates.includes(asset.name))) {
      throw new Error("Refusing to replace existing Mac update assets. Use a new version.");
    }
    assetPairs.push({
      ...dmgNames,
      build: () => buildSignedMacPackage(
        repositoryRoot,
        architecture,
        dmgNames.archiveName,
        dmgNames.checksumName,
        updates,
        env,
      ),
    });
  }

  const temporaryRoot = mkdtempSync(join(tmpdir(), "promi-release-"));
  try {
    const assets = release?.assets ?? [];
    const uploadPaths = [];
    for (const pair of assetPairs) {
      uploadPaths.push(...await prepareReleaseAssetPair({
        tag,
        assets,
        ...pair,
        temporaryRoot,
        env,
      }));
    }

    // Builds can take minutes. Reject local edits, branch movement or a concurrently moved tag
    // before the first GitHub write; never upload assets prepared from uncertain source identity.
    if (releaseSourceCommit(repositoryRoot, env) !== sourceCommit) {
      throw new Error("Source revision changed while building release assets.");
    }
    if (remoteBranchCommit(env) !== targetCommit) {
      throw new Error("Release target changed while preparing release assets; nothing was uploaded.");
    }
    const currentTagCommit = remoteTagCommit(tag, env);
    if (currentTagCommit && currentTagCommit !== targetCommit) {
      throw new Error(`${tag} moved while preparing release assets; nothing was uploaded.`);
    }
    if (tagCommit && currentTagCommit !== tagCommit) {
      throw new Error(`${tag} disappeared while preparing release assets; nothing was uploaded.`);
    }

    if (!release) {
      const createArguments = [
        "release",
        "create",
        tag,
        "--repo",
        TARGET_REPOSITORY,
        "--draft",
        "--title",
        `Promi ${tag}`,
        "--notes",
        `Promi ${tag}.\n\nBuilt from commit ${sourceCommit}.`,
      ];
      if (currentTagCommit) createArguments.push("--verify-tag");
      else createArguments.push("--target", targetCommit);
      run("gh", createArguments, { env, stdio: "inherit" });
      release = releaseInfo(tag, env);
      if (!release) throw new Error(`GitHub did not return the newly created ${tag} release.`);
    }

    if (uploadPaths.length > 0) {
      run("gh", [
        "release",
        "upload",
        tag,
        ...uploadPaths,
        "--repo",
        TARGET_REPOSITORY,
      ], { env, stdio: "inherit" });
    }

    if (release.isDraft) {
      run("gh", [
        "release",
        "edit",
        tag,
        "--repo",
        TARGET_REPOSITORY,
        "--draft=false",
        "--latest",
      ], { env, stdio: "inherit" });
    }

    const action = uploadPaths.length === 0 ? "Verified" : "Published";
    const archiveNames = assetPairs.map((pair) => pair.archiveName);
    log(`${action} ${archiveNames.join(" and ")} for ${TARGET_REPOSITORY} ${tag}.`);
    return {
      tag,
      sourceCommit,
      targetCommit,
      archiveNames,
      outcome: uploadPaths.length === 0 ? "unchanged" : "published",
    };
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

/** Refuses an archive whose RELEASE.json does not record the expected source and lock identity. */
export function verifyArchiveIdentity(archivePath, expected) {
  const root = mkdtempSync(join(tmpdir(), "promi-release-identity-"));
  try {
    execFileSync("tar", ["-xzf", archivePath, "-C", root, "promi/RELEASE.json", "promi/VERSION"]);
    return assertReleaseIdentity(join(root, "promi"), expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function releaseTag(version) {
  if (typeof version !== "string" || version.trim() !== version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/.test(version)) {
    throw new Error(`package.json version is not releasable: ${version || "missing"}`);
  }
  return `v${version}`;
}

export function releaseAssetNames(platform, architecture) {
  if (platform !== "darwin" && platform !== "linux") {
    throw new Error(`Promi releases do not support ${platform}.`);
  }
  const normalizedArchitecture = releaseArchitecture(architecture);
  const archiveName = `promi-${platform}-${normalizedArchitecture}.tar.gz`;
  return { archiveName, checksumName: `${archiveName}.sha256` };
}

export function electronReleaseAssetNames(version, architecture) {
  releaseTag(version);
  const normalizedArchitecture = releaseArchitecture(architecture);
  const archiveName = `Promi-${version}-${normalizedArchitecture}.dmg`;
  return { archiveName, checksumName: `${archiveName}.sha256` };
}

function releaseArchitecture(architecture) {
  if (architecture === "x64" || architecture === "arm64") return architecture;
  throw new Error(`Promi releases do not support ${architecture}.`);
}

export function releaseAssetPlan(assets, archiveName, checksumName) {
  const matching = (name) => assets.filter((asset) => asset.name === name);
  const archives = matching(archiveName);
  const checksums = matching(checksumName);
  if (archives.length > 1 || checksums.length > 1) {
    throw new Error("The release contains duplicate platform asset names.");
  }
  const archive = archives[0];
  const checksum = checksums[0];
  if (archive && checksum) return { kind: "verify", archive, checksum };
  if (archive) return { kind: "repair-checksum", archive };
  if (checksum) return { kind: "verify-checksum", checksum };
  return { kind: "build" };
}

async function prepareReleaseAssetPair({
  tag,
  assets,
  archiveName,
  checksumName,
  build,
  identity,
  temporaryRoot,
  env,
}) {
  const plan = releaseAssetPlan(assets, archiveName, checksumName);
  // A checksum/digest alone cannot prove an existing DMG's source identity. Until
  // desktop packaging carries verifiable metadata, never certify or repair a reused DMG.
  if (!identity && (plan.kind === "verify" || plan.kind === "repair-checksum")) {
    throw new Error(`Cannot verify source identity of existing ${archiveName}. Use a new version and validate the native DMG before publication.`);
  }
  if (plan.kind === "verify") {
    await verifyRemotePair(tag, plan.archive, plan.checksum, temporaryRoot, env, identity);
    return [];
  }
  if (plan.kind === "repair-checksum") {
    const checksum = await remoteArchiveChecksum(tag, plan.archive, temporaryRoot, env, identity);
    const checksumPath = join(temporaryRoot, checksumName);
    writeFileSync(checksumPath, `${checksum}  ${archiveName}\n`);
    return [checksumPath];
  }

  const local = await build();
  if (plan.kind === "verify-checksum") {
    const remoteChecksum = downloadChecksum(tag, plan.checksum, temporaryRoot, env);
    if (remoteChecksum !== local.checksum) {
      throw new Error(
        `${checksumName} already exists with different contents. Existing release assets are never replaced.`,
      );
    }
    return [local.archivePath, ...(local.updates ?? [])];
  }
  return [local.archivePath, local.checksumPath, ...(local.updates ?? [])];
}

function releaseSourceCommit(repositoryRoot, env) {
  requireCleanPushedMain(repositoryRoot, env);
  return gitOutput(repositoryRoot, ["rev-parse", "HEAD"], env);
}

function remoteBranchCommit(env) {
  const commit = ghOutput([
    "api", `repos/${TARGET_REPOSITORY}/commits/${TARGET_BRANCH}`, "--jq", ".sha",
  ], env);
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("The release target does not identify a valid commit.");
  return commit;
}

function requireCleanPushedMain(repositoryRoot, env) {
  if (gitOutput(repositoryRoot, ["branch", "--show-current"], env) !== TARGET_BRANCH) {
    throw new Error(`Releases must be published from ${TARGET_BRANCH}.`);
  }
  if (gitOutput(repositoryRoot, ["status", "--porcelain"], env)) {
    throw new Error("Commit or discard local changes before publishing a release.");
  }
  run("git", ["-C", repositoryRoot, "fetch", "--quiet", "origin", TARGET_BRANCH], {
    env,
    stdio: "inherit",
  });
  const head = gitOutput(repositoryRoot, ["rev-parse", "HEAD"], env);
  const pushed = gitOutput(repositoryRoot, ["rev-parse", `refs/remotes/origin/${TARGET_BRANCH}`], env);
  if (head !== pushed) throw new Error(`Local ${TARGET_BRANCH} must match origin/${TARGET_BRANCH}.`);
}

async function buildNativePackage(
  repositoryRoot,
  platform,
  architecture,
  archiveName,
  checksumName,
  env,
  identity,
) {
  if (platform !== process.platform || architecture !== process.arch) {
    throw new Error("Release packages must be built for the current native platform.");
  }
  run("pnpm", ["run", "package"], { cwd: repositoryRoot, env, stdio: "inherit" });
  const archivePath = join(repositoryRoot, "dist", "package", archiveName);
  const checksumPath = join(repositoryRoot, "dist", "package", checksumName);
  if (!existsSync(archivePath) || !existsSync(checksumPath)) {
    throw new Error(`Package build did not create ${archiveName} and its checksum.`);
  }
  const checksum = checksumFromFile(checksumPath, archiveName);
  const actual = await sha256(archivePath);
  if (checksum !== actual) throw new Error(`Local checksum does not match ${archiveName}.`);
  verifyArchiveIdentity(archivePath, identity);
  return { archivePath, checksumPath, checksum };
}

async function buildSignedMacPackage(
  repositoryRoot,
  architecture,
  archiveName,
  checksumName,
  updateNames,
  env,
) {
  if (process.platform !== "darwin" || architecture !== process.arch) {
    throw new Error("Electron DMGs must be built for the current native Mac architecture.");
  }
  // Do not mistake output left by an earlier build for this verified source snapshot.
  const dist = join(repositoryRoot, "apps", "desktop", "dist");
  const updates = updateNames.map(name => join(dist, name));
  for (const path of [join(dist, archiveName), ...updates]) rmSync(path, { force: true });
  // The signed packager first validates and staples the app and DMG, then
  // creates and tests the corresponding ZIP and writes its feed last.
  run("pnpm", ["--filter", "@promi/desktop", "package:mac", "--signed"], {
    cwd: repositoryRoot,
    env,
    stdio: "inherit",
  });
  const archivePath = join(repositoryRoot, "apps", "desktop", "dist", archiveName);
  const checksumPath = join(repositoryRoot, "apps", "desktop", "dist", checksumName);
  if (!existsSync(archivePath)) {
    throw new Error(`Electron Builder did not create ${archiveName}.`);
  }
  const checksum = await sha256(archivePath);
  writeFileSync(checksumPath, `${checksum}  ${archiveName}\n`);
  return { archivePath, checksumPath, checksum, updates };
}

function releaseInfo(tag, env) {
  const result = execute("gh", [
    "release",
    "view",
    tag,
    "--repo",
    TARGET_REPOSITORY,
    "--json",
    "assets,isDraft,isPrerelease,tagName,url",
  ], { env });
  if (result.status === 0) return JSON.parse(result.stdout);
  if (/release not found/i.test(result.stderr)) return undefined;
  throw commandError("gh", result.arguments, result.stderr);
}

function remoteTagCommit(tag, env) {
  let result = execute("gh", [
    "api",
    `repos/${TARGET_REPOSITORY}/git/ref/tags/${encodeURIComponent(tag)}`,
    "--jq",
    ".object.type + \" \" + .object.sha",
  ], { env });
  if (result.status !== 0) {
    if (/HTTP 404/i.test(result.stderr)) return undefined;
    throw commandError("gh", result.arguments, result.stderr);
  }
  let [type, sha] = result.stdout.trim().split(" ");
  for (let depth = 0; type === "tag" && depth < 5; depth += 1) {
    result = execute("gh", [
      "api",
      `repos/${TARGET_REPOSITORY}/git/tags/${sha}`,
      "--jq",
      ".object.type + \" \" + .object.sha",
    ], { env });
    if (result.status !== 0) throw commandError("gh", result.arguments, result.stderr);
    [type, sha] = result.stdout.trim().split(" ");
  }
  if (type !== "commit" || !/^[0-9a-f]{40}$/.test(sha ?? "")) {
    throw new Error(`${tag} does not resolve to a valid commit.`);
  }
  return sha;
}

async function verifyRemotePair(tag, archive, checksum, temporaryRoot, env, identity) {
  const expected = downloadChecksum(tag, checksum, temporaryRoot, env);
  const actual = await assetChecksum(tag, archive, temporaryRoot, env, identity);
  if (expected !== actual) throw new Error(`${archive.name} does not match ${checksum.name}.`);
}

async function remoteArchiveChecksum(tag, archive, temporaryRoot, env, identity) {
  return assetChecksum(tag, archive, temporaryRoot, env, identity);
}

async function assetChecksum(tag, asset, temporaryRoot, env, identity) {
  const destination = join(temporaryRoot, asset.name);
  downloadAsset(tag, asset.name, destination, env);
  const actual = await sha256(destination);
  if (asset.digest != null && asset.digest !== `sha256:${actual}`) {
    throw new Error(`${asset.name} does not match its GitHub digest.`);
  }
  if (identity) verifyArchiveIdentity(destination, identity);
  return actual;
}

function downloadChecksum(tag, asset, temporaryRoot, env) {
  const destination = join(temporaryRoot, asset.name);
  downloadAsset(tag, asset.name, destination, env);
  const archiveName = asset.name.endsWith(".sha256")
    ? asset.name.slice(0, -".sha256".length)
    : asset.name;
  return checksumFromFile(destination, archiveName);
}

function downloadAsset(tag, name, destination, env) {
  run("gh", [
    "release",
    "download",
    tag,
    "--repo",
    TARGET_REPOSITORY,
    "--pattern",
    name,
    "--output",
    destination,
    "--clobber",
  ], { env, stdio: "inherit" });
}

function checksumFromFile(path, archiveName) {
  const lines = readFileSync(path, "utf8").trim().split("\n");
  for (const line of lines) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match?.[2] === archiveName) return match[1].toLowerCase();
  }
  throw new Error(`Checksum file does not contain ${archiveName}.`);
}

function sha256(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolveHash(hash.digest("hex")));
  });
}

function ghOutput(arguments_, env) {
  return run("gh", arguments_, { env }).stdout.trim();
}

function gitOutput(cwd, arguments_, env) {
  return run("git", ["-C", cwd, ...arguments_], { env }).stdout.trim();
}

function run(command, arguments_, options) {
  const result = execute(command, arguments_, options);
  if (result.status !== 0) throw commandError(command, arguments_, result.stderr);
  return result;
}

function execute(command, arguments_, { cwd, env, stdio = "pipe" }) {
  const result = spawnSync(command, arguments_, {
    cwd,
    encoding: "utf8",
    env,
    stdio,
  });
  if (result.error) throw result.error;
  return {
    arguments: arguments_,
    status: result.status ?? 1,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
  };
}

function commandError(command, arguments_, stderr) {
  const detail = stderr.trim();
  return new Error(`${command} ${arguments_.join(" ")} failed${detail ? `: ${detail}` : ""}`);
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : undefined;
if (invokedPath === import.meta.url) {
  publishNativeRelease().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
