import { cpSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import * as asar from "@electron/asar";
import { assertNativeAsarClosure, assertNativePackageClosure } from "../../../scripts/native-production-closure.mjs";
import { assertPortableTree, licenseAssets, requireAsset, requiredAssets } from "../../../scripts/package-cli-assembly.mjs";
import { verifyDependencyNotices, verifyNotices } from "../../../scripts/third-party-notices.mjs";

export function verifyElectronLegalResources(resourcesRoot) {
  for (const asset of licenseAssets) requireAsset(resourcesRoot, asset);
  verifyNotices(resourcesRoot);
  verifyDependencyNotices(resourcesRoot, ["core/node_modules"]);
  // Electron's npm installer license is not Chromium's third-party license collection.
  for (const asset of ["LICENSE", "LICENSES.chromium.html"]) {
    requireAsset(resourcesRoot, `third-party-electron/${asset}`);
  }
}

/** The same compiled core resources must survive both CLI and Electron assembly. */
export function verifyElectronRuntimeResources(resourcesRoot) {
  assertNativePackageClosure(resourcesRoot);
  assertNativeAsarClosure(join(resourcesRoot, "app.asar"), asar);
  for (const asset of requiredAssets.filter((path) => path.startsWith("packages/core/dist/"))) {
    requireAsset(resourcesRoot, asset.slice("packages/".length));
  }
}

export function beforePack(context) {
  const repositoryRoot = resolve(context.packager.projectDir, "../..");
  for (const asset of licenseAssets) requireAsset(repositoryRoot, asset);
  verifyNotices(repositoryRoot, { source: true });
  for (const asset of ["LICENSE", "LICENSES.chromium.html"]) {
    requireAsset(join(context.packager.projectDir, "node_modules/electron/dist"), asset);
  }
}

// Only trim the private desktop copy. Some dependencies (including Promi
// workspaces and pi-mcp-adapter) execute TypeScript directly.
function runtimeFile(path, platform) {
  if (/\.(?:[cm]?[jt]s\.map|d\.[cm]?ts(?:\.map)?|tsbuildinfo)$/u.test(path)) return false;
  if (/\/node_modules\/(?:openai|@anthropic-ai\/sdk|zod)\/src$/u.test(path)) return false;
  if (path.endsWith("/@anthropic-ai/sandbox-runtime/vendor/srt-win")) return platform === "win32";
  if (path.endsWith("/@anthropic-ai/sandbox-runtime/vendor/seccomp")) return platform === "linux";

  // recheck includes its own JS worker. Exclude both the optional accelerators
  // and their pnpm links. The archive test exercises the actual checkSync API.
  return !/\/node_modules\/recheck-(?:jar|(?:macos|linux|windows)-(?:x64|arm64))$/u.test(path);
}

export function afterPack(context) {
  const resourcesRoot = context.electronPlatformName === "darwin"
    ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents/Resources")
    : join(context.appOutDir, "resources");
  // Preserve pnpm's hidden store and relative symlinks before signing the app.
  const modules = join(resourcesRoot, "core/node_modules");
  const source = join(context.packager.projectDir, "core-deploy/node_modules");
  cpSync(source, modules, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (file) => runtimeFile(relative(source, file).split(sep).join("/"), context.electronPlatformName),
  });
  assertPortableTree(modules);
  verifyElectronLegalResources(resourcesRoot);
  verifyElectronRuntimeResources(resourcesRoot);
}
