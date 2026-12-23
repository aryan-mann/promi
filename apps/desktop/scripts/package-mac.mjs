#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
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

// Refuse incomplete notices before spending time building or deploying dependencies.
beforePack({ packager: { projectDir: desktopRoot } });
run("pnpm", ["run", "build"]);
rmSync(coreDeploy, { recursive: true, force: true });
run("pnpm", [
  "--filter",
  "@promi/core",
  "deploy",
  "--prod",
  "--legacy",
  coreDeploy,
]);
// Audit the exact production deployment before Electron assembles any bytes.
assertNativePackageClosure(coreDeploy);
// This inactive deploy root is the exact extraResources source for core/.
// Do not rewrite the workspace, store, packaged ASAR or dependency identities.
cleanPrivateApplicationExports(coreDeploy, ['.']);
for (const relativePath of ["start.md", "configs/sandbox.md", "dev/start.md", "features/automations.md"]) {
  const path = resolve(coreDeploy, "dist", "product-docs", relativePath);
  if (!existsSync(path)) throw new Error(`Core deploy is missing product documentation: ${path}`);
}
run("pnpm", [
  "exec",
  "electron-builder",
  "--mac",
  "dmg",
  `--${process.arch}`,
], {
  ...process.env,
  CSC_IDENTITY_AUTO_DISCOVERY: "false",
});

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
