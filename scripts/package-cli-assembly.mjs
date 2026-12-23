import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { noticeAssets, verifyDependencyNotices, verifyNotices } from "./third-party-notices.mjs";

import { applicationAssets, bundledNames, copiedBrowserScripts, supportScripts } from "./package-cli-inventory.mjs";
import { assertNativePackageClosure, nativeProductionGraph } from "./native-production-closure.mjs";

export { browserScripts } from "./package-cli-inventory.mjs";
export const licenseAssets = ["LICENSE", "NOTICE", ...noticeAssets];
export const requiredAssets = [
  ...applicationAssets,
  ...licenseAssets,
  "promi", "VERSION", "RELEASE.json", "packages/core/package.json",
  ...["start.md", "configs/sandbox.md", "dev/start.md", "features/automations.md"]
    .map((name) => `packages/core/dist/product-docs/${name}`),
  "packages/core/dist/prompts/umm.md",
  "apps/desktop/out/renderer/index.html",
];

export function containedPath(root, path) {
  const offset = relative(root, path);
  return offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset);
}

export function requireAsset(root, asset) {
  const path = join(root, asset);
  let canonical;
  try { canonical = realpathSync(path); }
  catch (error) { throw new Error(`Missing required package asset: ${asset}`, { cause: error }); }
  if (!containedPath(realpathSync(root), canonical)) {
    throw new Error(`Required package asset escapes bundle: ${asset}`);
  }
  const stat = lstatSync(canonical);
  if (!stat.isFile()) throw new Error(`Required package asset is not a file: ${asset}`);
  if (stat.size === 0) throw new Error(`Required package asset is empty: ${asset}`);
  return canonical;
}

export function copyAsset(sourceRoot, asset, destination) {
  const source = join(sourceRoot, asset);
  const canonical = realpathSync(source);
  if (!containedPath(realpathSync(sourceRoot), canonical)) {
    throw new Error(`Source package asset escapes its root: ${source}`);
  }
  mkdirSync(dirname(destination), { recursive: true });
  // Preserve relative links. cp's default rewrites them to absolute staging paths.
  cpSync(source, destination, { recursive: true, verbatimSymlinks: true });
}

export function copyLicenseAssets(repositoryRoot, bundleRoot) {
  // Validate everything before copying; incomplete legal coverage is not a valid package.
  for (const asset of licenseAssets) requireAsset(repositoryRoot, asset);
  const { assets } = verifyNotices(repositoryRoot);
  for (const asset of new Set([...licenseAssets, ...assets])) {
    requireAsset(repositoryRoot, asset);
    copyAsset(repositoryRoot, asset, join(bundleRoot, asset));
  }
}

export function rebaseAbsoluteLinks(root, mappings) {
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    const stats = lstatSync(path);
    if (stats.isDirectory()) { rebaseAbsoluteLinks(path, mappings); continue; }
    if (!stats.isSymbolicLink()) continue;
    const target = readlinkSync(path);
    if (!isAbsolute(target)) continue;
    const canonicalTarget = realpathSync(path);
    const mapping = mappings.find(([source]) => containedPath(realpathSync(source), canonicalTarget));
    if (!mapping) throw new Error(`Cannot make absolute package link portable: ${path} -> ${target}`);
    const [source, destination] = mapping;
    const portableTarget = join(destination, relative(realpathSync(source), canonicalTarget));
    unlinkSync(path);
    symlinkSync(relative(dirname(path), portableTarget), path);
  }
}

export function assertPortableTree(root) {
  const canonicalRoot = realpathSync(root);
  const walk = (directory) => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      const stats = lstatSync(path);
      if (stats.isDirectory()) { walk(path); continue; }
      if (!stats.isSymbolicLink()) continue;
      const target = readlinkSync(path);
      if (isAbsolute(target)) throw new Error(`Absolute package link is not portable: ${path} -> ${target}`);
      let canonical;
      try { canonical = realpathSync(path); }
      catch (error) { throw new Error(`Broken package link: ${path} -> ${target}`, { cause: error }); }
      if (!containedPath(canonicalRoot, canonical)) {
        throw new Error(`Package link escapes bundle: ${path} -> ${target}`);
      }
    }
  };
  walk(root);
}

export async function assembleBrowserScripts(repositoryRoot, bundleRoot) {
  for (const asset of supportScripts) copyAsset(repositoryRoot, asset, join(bundleRoot, asset));
  const outputDirectory = join(bundleRoot, "apps/desktop/scripts");
  for (const script of copiedBrowserScripts) {
    copyAsset(repositoryRoot, `apps/desktop/scripts/${script}`, join(outputDirectory, script));
  }
  // Bundle workspace TypeScript and wire schemas. Keep the browser entry at
  // its original location: import.meta.dirname determines core/renderer paths.
  // Build via the already-declared CLI runtime Vite dependency, not an undeclared root dependency.
  const runtimeRequire = createRequire(join(repositoryRoot, "packages/cli-runtime/package.json"));
  const { build } = await import(pathToFileURL(runtimeRequire.resolve("vite")).href);
  await build({
    configFile: false,
    root: repositoryRoot,
    plugins: [nativeProductionGraph()],
    build: {
      target: "node22", minify: false, sourcemap: false,
      outDir: outputDirectory, emptyOutDir: false,
      lib: {
        entry: Object.fromEntries(bundledNames.map(name => [
          name, join(repositoryRoot, "apps/desktop/scripts", `${name}.mjs`),
        ])),
        formats: ["es"], fileName: (_format, name) => `${name}.mjs`,
      },
      rollupOptions: { external: (id) => id.startsWith("node:") },
    },
  });
}

export function assertRendererAssets(rendererRoot) {
  const index = requireAsset(rendererRoot, "index.html");
  const references = [...readFileSync(index, "utf8").matchAll(/\b(?:src|href)=["']([^"']+)["']/g)]
    .map((match) => match[1]);
  const manifest = references.find((reference) => reference.endsWith(".webmanifest"));
  if (manifest) {
    const contents = JSON.parse(readFileSync(requireAsset(rendererRoot, manifest), "utf8"));
    for (const icon of contents.icons ?? []) references.push(icon.src);
  }
  for (const reference of references) {
    if (typeof reference !== "string" || /^(?:[a-z]+:|\/\/)/i.test(reference)) {
      throw new Error(`Renderer asset must be local: ${String(reference)}`);
    }
    requireAsset(rendererRoot, decodeURIComponent(reference.split(/[?#]/)[0]).replace(/^\//, ""));
  }
}

export function verifyBundle(bundleRoot) {
  for (const asset of requiredAssets) requireAsset(bundleRoot, asset);
  verifyNotices(bundleRoot);
  assertPortableTree(bundleRoot);
  assertNativePackageClosure(bundleRoot);
  verifyDependencyNotices(bundleRoot, ["node_modules", "packages/core/node_modules"]);
  assertRendererAssets(join(bundleRoot, "apps/desktop/out/renderer"));
  if ((lstatSync(join(bundleRoot, "promi")).mode & 0o111) === 0) {
    throw new Error("Packaged promi launcher is not executable");
  }
  assertReleaseIdentity(bundleRoot);
  const result = execFileSync(process.execPath, [
    "--experimental-vm-modules", "--experimental-import-meta-resolve",
    fileURLToPath(new URL("./package-cli-import-check.mjs", import.meta.url)), resolve(bundleRoot),
  ], {
    cwd: bundleRoot,
    // No NODE_PATH, loader flags, profile credentials or repository environment in the probe.
    env: { PATH: process.env.PATH }, encoding: "utf8", timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(result);
}

// Release identity: which source revision and dependency lock produced this bundle.
export const RELEASE_IDENTITY_FILE = "RELEASE.json";
const SOURCE_COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function lockfileHash(repositoryRoot) {
  return createHash("sha256").update(readFileSync(join(repositoryRoot, "pnpm-lock.yaml"))).digest("hex");
}

export function gitSource(repositoryRoot) {
  const git = (arguments_) => execFileSync("git", ["-C", repositoryRoot, ...arguments_], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  try {
    // Only this checkout's own repository counts, never an enclosing one.
    if (realpathSync(git(["rev-parse", "--show-toplevel"])) !== realpathSync(repositoryRoot)) return undefined;
    return { commit: git(["rev-parse", "HEAD"]), dirty: git(["status", "--porcelain"]) !== "" };
  } catch {
    return undefined;
  }
}

/**
 * Identity recorded in a bundle. A release passes its verified source commit; otherwise
 * the checkout's Git HEAD is used. Without either, the source is recorded as unknown,
 * which a release refuses.
 */
export function releaseIdentity({
  repositoryRoot, bundleRoot, env = process.env, platform, architecture,
  lockfileSha256 = lockfileHash(repositoryRoot), git = gitSource(repositoryRoot),
}) {
  const packageJson = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
  const declared = env.PROMI_RELEASE_SOURCE_COMMIT?.trim();
  if (declared !== undefined && !SOURCE_COMMIT.test(declared)) {
    throw new Error(`PROMI_RELEASE_SOURCE_COMMIT is not a full commit id: ${declared}`);
  }
  const runtime = JSON.parse(readFileSync(
    requireAsset(bundleRoot, "packages/core/node_modules/@promi/runtime/package.json"), "utf8",
  ));
  const nativeSdk = runtime.dependencies?.["@earendil-works/pi-durable"];
  if (!/^\d+\.\d+\.\d+$/u.test(nativeSdk ?? "")) throw new Error("Native SDK must have an exact release version");
  return {
    schema: 1,
    version: packageJson.version,
    sourceCommit: declared || git?.commit || null,
    sourceDirty: git ? git.dirty : null,
    lockfileSha256,
    nativeRuntime: runtime.version,
    nativeSdk,
    node: packageJson.engines?.node ?? null,
    platform,
    architecture,
  };
}

/** Validates a bundle's RELEASE.json and, when given, that it matches the expected identity. */
export function assertReleaseIdentity(bundleRoot, expected = {}) {
  let identity;
  try { identity = JSON.parse(readFileSync(requireAsset(bundleRoot, RELEASE_IDENTITY_FILE), "utf8")); }
  catch (error) { throw new Error(`Package ${RELEASE_IDENTITY_FILE} is missing or unreadable`, { cause: error }); }
  const version = readFileSync(requireAsset(bundleRoot, "VERSION"), "utf8").trim();
  if (identity?.schema !== 1) throw new Error(`Package ${RELEASE_IDENTITY_FILE} has unsupported schema ${String(identity?.schema)}`);
  if (identity.version !== version) throw new Error(`Package ${RELEASE_IDENTITY_FILE} names version ${String(identity.version)}, but VERSION is ${version}`);
  if (identity.sourceCommit !== null && !SOURCE_COMMIT.test(identity.sourceCommit)) throw new Error(`Package ${RELEASE_IDENTITY_FILE} has an invalid source commit`);
  if (!SHA256.test(identity.lockfileSha256)) throw new Error(`Package ${RELEASE_IDENTITY_FILE} has an invalid lockfile hash`);
  for (const [field, value] of Object.entries(expected)) {
    if (identity[field] !== value) {
      throw new Error(`Package ${RELEASE_IDENTITY_FILE} records ${field} ${JSON.stringify(identity[field])}, expected ${JSON.stringify(value)}`);
    }
  }
  return identity;
}

export function verifyArchive(archivePath) {
  const extractionRoot = mkdtempSync(join(tmpdir(), "promi-archive-check-"));
  try {
    execFileSync("tar", ["-xzf", resolve(archivePath), "-C", extractionRoot]);
    return verifyBundle(join(extractionRoot, "promi"));
  } finally { rmSync(extractionRoot, { recursive: true, force: true }); }
}

// Explicit verification command; never imports either application entry point.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(verifyArchive(process.argv[2]), null, 2)}\n`);
}
