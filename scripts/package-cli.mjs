import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  assembleBrowserScripts, copyAsset, copyLicenseAssets, gitSource, lockfileHash, rebaseAbsoluteLinks, RELEASE_IDENTITY_FILE,
  releaseIdentity, verifyArchive, verifyBundle,
} from "./package-cli-assembly.mjs";

import { verifyNotices } from "./third-party-notices.mjs";
import { cleanPrivateApplicationExports } from "./private-application-exports.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");
verifyNotices(repositoryRoot, { source: true });
const platform = supportedPlatform(process.platform);
const architecture = supportedArchitecture(process.arch);
const outputDirectory = resolve(repositoryRoot, "dist", "package");
const artifactName = `promi-${platform}-${architecture}.tar.gz`;
const artifactPath = join(outputDirectory, artifactName);
const checksumPath = `${artifactPath}.sha256`;
const workspaceStatePath = resolve(
  repositoryRoot,
  "node_modules/.pnpm-workspace-state-v1.json",
);
const originalWorkspaceState = existsSync(workspaceStatePath)
  ? readFileSync(workspaceStatePath)
  : undefined;
// Identify the source and dependency lock before pnpm deploy can touch workspace state.
const lockfileSha256 = lockfileHash(repositoryRoot);
const git = gitSource(repositoryRoot);
const temporaryRoot = mkdtempSync(join(tmpdir(), "promi-package-"));
const bundleRoot = join(temporaryRoot, "promi");
const coreDeploy = join(temporaryRoot, "core-deploy");
const runtimeDeploy = join(temporaryRoot, "runtime-deploy");

try {
  copyLicenseAssets(repositoryRoot, bundleRoot);
  // pnpm 12's legacy hoisted deploy can report success while materializing packages
  // in the source workspace instead of the deploy root. Isolated links stay in deploy.
  runPnpm([
    "--node-linker=isolated",
    "--config.allow-unused-patches=true",
    "--filter",
    "@promi/core",
    "deploy",
    "--prod",
    "--legacy",
    coreDeploy,
  ]);
  runPnpm([
    "--node-linker=isolated",
    "--config.allow-unused-patches=true",
    "--filter",
    "@promi/cli-runtime",
    "deploy",
    "--prod",
    "--legacy",
    runtimeDeploy,
  ]);
  copyAsset(coreDeploy, "package.json", join(bundleRoot, "packages/core/package.json"));
  copyAsset(coreDeploy, "dist", join(bundleRoot, "packages/core/dist"));
  copyAsset(coreDeploy, "node_modules", join(bundleRoot, "packages/core/node_modules"));
  copyAsset(runtimeDeploy, "node_modules", join(bundleRoot, "node_modules"));
  rebaseAbsoluteLinks(join(bundleRoot, "node_modules"), [
    [join(runtimeDeploy, "node_modules"), join(bundleRoot, "node_modules")],
  ]);
  rebaseAbsoluteLinks(join(bundleRoot, "packages/core/node_modules"), [
    [join(coreDeploy, "node_modules"), join(bundleRoot, "packages/core/node_modules")],
  ]);
  copyAsset(repositoryRoot, "apps/desktop/out/renderer", join(bundleRoot, "apps/desktop/out/renderer"));
  await assembleBrowserScripts(repositoryRoot, bundleRoot);
  copyAsset(repositoryRoot, "packages/cli-runtime/cli.mjs", join(bundleRoot, "packages/cli-runtime/cli.mjs"));
  copyAsset(repositoryRoot, "packages/cli-runtime/promi", join(bundleRoot, "promi"));
  chmodSync(join(bundleRoot, "promi"), 0o755);
  writeFileSync(
    join(bundleRoot, "VERSION"),
    `${JSON.parse(readFileSync(resolve(repositoryRoot, "package.json"), "utf8")).version}\n`,
  );
  writeFileSync(
    join(bundleRoot, RELEASE_IDENTITY_FILE),
    `${JSON.stringify(releaseIdentity({ repositoryRoot, bundleRoot, platform, architecture, lockfileSha256, git }), null, 2)}\n`,
  );

  // Artifact-only metadata: source typing remains valid in the workspace, while
  // this private compiled application does not advertise source files it omits.
  cleanPrivateApplicationExports(bundleRoot, [".", "packages/core"]);

  // Fail before emitting an archive if required imports/assets are missing or escape staging.
  verifyBundle(bundleRoot);
  mkdirSync(outputDirectory, { recursive: true });
  rmSync(artifactPath, { force: true });
  rmSync(checksumPath, { force: true });
  execFileSync("tar", ["-czf", artifactPath, "-C", temporaryRoot, "promi"], {
    stdio: "inherit",
  });
  try {
    // Verify the bytes users extract, outside the checkout/deploy layout, without launching Promi.
    verifyArchive(artifactPath);
  } catch (error) {
    rmSync(artifactPath, { force: true });
    throw error;
  }
  const checksum = await sha256(artifactPath);
  writeFileSync(checksumPath, `${checksum}  ${artifactName}\n`);
  process.stdout.write(`${artifactPath}\n${checksumPath}\n`);
} finally {
  if (originalWorkspaceState) writeFileSync(workspaceStatePath, originalWorkspaceState);
  else if (existsSync(workspaceStatePath)) unlinkSync(workspaceStatePath);
  rmSync(temporaryRoot, { recursive: true, force: true });
}

function runPnpm(arguments_) {
  execFileSync("pnpm", arguments_, { cwd: repositoryRoot, stdio: "inherit" });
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

function supportedPlatform(value) {
  if (value === "darwin" || value === "linux") return value;
  throw new Error(`Promi bundles do not support ${value}`);
}

function supportedArchitecture(value) {
  if (value === "arm64" || value === "x64") return value;
  throw new Error(`Promi bundles do not support ${value}`);
}
