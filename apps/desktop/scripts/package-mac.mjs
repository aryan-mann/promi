#!/usr/bin/env node

import { createHash } from "node:crypto";
import { macAssets, macFeed } from "./mac-update.mjs";
import { spawnSync } from "node:child_process";
import {
  cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync,
  rmSync, statSync, writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { assertPortableTree, rebaseAbsoluteLinks } from "../../../scripts/package-cli-assembly.mjs";
import { beforePack } from "./package-legal.mjs";
import { cleanPrivateApplicationExports } from "../../../scripts/private-application-exports.mjs";
import { assertNativePackageClosure } from "../../../scripts/native-production-closure.mjs";

if (process.platform !== "darwin") {
  throw new Error("The Electron DMG must be packaged on macOS.");
}
if (process.arch !== "arm64" && process.arch !== "x64") {
  throw new Error(`Unsupported macOS architecture: ${process.arch}`);
}

const desktopRoot = resolve(import.meta.dirname, "..");
const coreDeploy = resolve(desktopRoot, "core-deploy");

const release = process.argv.includes("--signed");
const identity = process.env.CSC_NAME?.trim();
const profile = process.env.APPLE_KEYCHAIN_PROFILE?.trim();
if (release && (!identity || identity === "-" || !profile)) {
  throw new Error("Publishing needs a Developer ID Application identity (CSC_NAME) and APPLE_KEYCHAIN_PROFILE for notarization.");
}

// Refuse incomplete notices before spending time building or deploying dependencies.
beforePack({ packager: { projectDir: desktopRoot } });
run("pnpm", ["run", "build"]);
rmSync(coreDeploy, { recursive: true, force: true });
run("pnpm", [
  "--node-linker=isolated",
  "--config.allow-unused-patches=true",
  "--filter",
  "@promi/core",
  "deploy",
  "--prod",
  "--legacy",
  coreDeploy,
]);
// Audit the exact production deployment before Electron assembles any bytes.
rebaseAbsoluteLinks(coreDeploy, [[coreDeploy, coreDeploy]]);
// pnpm records absolute store paths here. The installed application never uses them.
rmSync(resolve(coreDeploy, "node_modules/.modules.yaml"), { force: true });
assertPortableTree(coreDeploy);
assertNativePackageClosure(coreDeploy);
// Edit only the inactive deploy root before copying the runtime.
// Do not rewrite the workspace, store, packaged ASAR or dependency identities.
cleanPrivateApplicationExports(coreDeploy, ['.']);
for (const relativePath of ["start.md", "configs/sandbox.md", "dev/start.md", "features/automations.md"]) {
  const path = resolve(coreDeploy, "dist", "product-docs", relativePath);
  if (!existsSync(path)) throw new Error(`Core deploy is missing product documentation: ${path}`);
}
// Bundle only compiled entry points. The workspace contains TypeScript packages and
// the staged core, neither of which belongs in the Electron shell archive.
const shell = resolve(desktopRoot, "dist/shell");
const { name, productName, main, version, description, author, license, devDependencies } =
  JSON.parse(readFileSync(resolve(desktopRoot, "package.json"), "utf8"));
rmSync(shell, { recursive: true, force: true });
mkdirSync(shell, { recursive: true });
writeFileSync(resolve(shell, "package.json"), JSON.stringify({ name, productName, main, version, description, author, license }));
cpSync(resolve(desktopRoot, "out"), resolve(shell, "out"), { recursive: true });
run("pnpm", [
  "exec",
  "electron-builder",
  "--publish", "never",
  "--config.electronVersion=" + devDependencies.electron,
  "--config.electronDist=" + resolve(desktopRoot, "node_modules/electron/dist"),
  ...(release
    ? ["--config.mac.identity=" + identity, "--config.forceCodeSigning=true"]
    : ["--config.mac.identity=-", "--config.mac.notarize=false"]),
  "--mac",
  "dmg",
  `--${process.arch}`,
], {
  ...process.env,
  CSC_IDENTITY_AUTO_DISCOVERY: release ? "true" : "false",
});

const application = resolve(desktopRoot, process.arch === "arm64" ? "dist/mac-arm64" : "dist/mac", "Promi.app");
const assets = macAssets(version, process.arch);
const dmg = resolve(desktopRoot, "dist", assets.dmg);
run("/usr/bin/codesign", ["--verify", "--deep", "--strict", application]);
// electron-builder assembles a read-only image. Use macOS's LZMA encoder
// before signing it. Updates use the ZIP feed, never a DMG blockmap.
const staging = mkdtempSync(resolve(desktopRoot, "dist/encode-"));
try {
  const encoded = resolve(staging, assets.dmg);
  run("/usr/bin/hdiutil", ["convert", dmg, "-quiet", "-format", "ULMO", "-o", encoded]);
  run("/usr/bin/hdiutil", ["verify", "-quiet", encoded]);
  renameSync(encoded, dmg);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
if (release) {
  // Require a Developer ID signature and stapled ticket before preparing the update.
  run("/usr/bin/codesign", ["--verify", "-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists", application]);
  run("/usr/bin/xcrun", ["stapler", "validate", application]);
  // CSC_NAME may be only part of the name. Use the actual app signer.
  const signature = spawnSync("/usr/bin/codesign", ["--display", "--verbose=4", application], { encoding: "utf8" });
  const signer = signature.stderr?.match(/^Authority=(Developer ID Application: .+)$/mu)?.[1];
  if (signature.status !== 0 || !signer) throw new Error("Cannot identify the Developer ID app signer.");
  run("/usr/bin/codesign", ["--force", "--sign", signer, "--timestamp", dmg]);
  run("/usr/bin/codesign", ["--verify", "--strict", dmg]);
  run("/usr/bin/xcrun", ["notarytool", "submit", dmg, "--keychain-profile", profile, "--wait"]);
  run("/usr/bin/xcrun", ["stapler", "staple", dmg]);
  run("/usr/bin/xcrun", ["stapler", "validate", dmg]);
}

// Exercise the exact same archive and metadata path for local builds, in a
// separate preview folder which the release command cannot publish.
const updateRoot = resolve(desktopRoot, release ? "dist" : "dist/preview");
mkdirSync(updateRoot, { recursive: true });
const zip = resolve(updateRoot, assets.zip);
const feed = resolve(updateRoot, assets.feed);
for (const path of [zip, feed, zip + ".sha256"]) rmSync(path, { force: true });
run("/usr/bin/ditto", ["-c", "-k", "--zlibCompressionLevel", "9", "--keepParent", application, zip]);
run("/usr/bin/unzip", ["-tq", zip]);
const hash = createHash("sha256");
for await (const bytes of createReadStream(zip)) hash.update(bytes);
const digest = hash.digest("hex");
const metadata = macFeed(version, process.arch, digest, statSync(zip).size);
writeFileSync(zip + ".sha256", digest + "  " + assets.zip + "\n");
writeFileSync(feed, JSON.stringify(metadata, null, 2) + "\n");

function run(command, arguments_, env = process.env) {
  const result = spawnSync(command, arguments_, {
    cwd: desktopRoot,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${arguments_.join(" ")} failed with status ${String(result.status)}`);
  }
}
