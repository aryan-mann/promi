import { join, resolve } from "node:path";
import * as asar from "@electron/asar";
import { assertNativeAsarClosure, assertNativePackageClosure } from "../../../scripts/native-production-closure.mjs";
import { licenseAssets, requireAsset, requiredAssets } from "../../../scripts/package-cli-assembly.mjs";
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

export function afterPack(context) {
  const resourcesRoot = context.electronPlatformName === "darwin"
    ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents/Resources")
    : join(context.appOutDir, "resources");
  verifyElectronLegalResources(resourcesRoot);
  verifyElectronRuntimeResources(resourcesRoot);
}
