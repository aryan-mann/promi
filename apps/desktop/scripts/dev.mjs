import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { configureDevelopmentProfile } from "./development-profile.mjs";
import { registerRuntimeInstance } from "./runtime-manifest.mjs";

const productionMode = process.argv.includes("--production");
if (!productionMode) configureDevelopmentProfile();

/**
 * Electron runner for watched development or compiled production output.
 *
 * Development watches the standalone core and uses electron-vite for React and CSS HMR. Production
 * runs the bundles built by the package script without source watchers. This owns its child process
 * so stopping the launcher cannot leak an Electron instance.
 */

const LOG = "/tmp/prom-electron.log";
const cwd = resolve(import.meta.dirname, "..");
const hmr = !productionMode && process.argv.includes("--hmr");
const logPrefix = productionMode ? "electron" : "electron-dev";
let runtimeRegistration;
try {
  runtimeRegistration = registerRuntimeInstance({
    repositoryRoot: resolve(cwd, "../.."),
    mode: productionMode ? "production" : "development",
    surface: "electron",
    exposure: "desktop",
    launchCommand: productionMode ? "pnpm start:electron" : "pnpm dev:electron",
  });
} catch (error) {
  console.error(`[${logPrefix}] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

mkdirSync(dirname(LOG), { recursive: true });
const logStream = createWriteStream(LOG, { flags: "w" });

const children = [];
let shuttingDown = false;

function stopAll(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) child.kill("SIGTERM");
  logStream.end();
  try {
    runtimeRegistration.markStopped({ exitCode: code });
  } catch (error) {
    console.error(
      `[${logPrefix}] could not update runtime manifest: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  process.exit(code);
}

function start(name, command, args, { toLog = false, oneShot = false } = {}) {
  const child = spawn(command, args, {
    cwd,
    stdio: ["ignore", toLog ? "pipe" : "inherit", toLog ? "pipe" : "inherit"],
  });

  if (toLog) {
    child.stdout?.pipe(logStream, { end: false });
    child.stderr?.pipe(logStream, { end: false });
  }

  // A one-shot task finishing is expected; a long-running one exiting means we are done.
  if (!oneShot) {
    child.on("exit", (code) => {
      if (shuttingDown) return;
      console.log(`[${logPrefix}] ${name} exited with code ${code}`);
      stopAll(code ?? 0);
    });
  }

  children.push(child);
  return child;
}

/**
 * Build the core once, and wait for it.
 *
 * Nothing may spawn the core until its output is complete on disk. Starting Electron in parallel
 * with the first build can expose `serve.mjs` before its extension entry points have been written,
 * which fails as "Extension path does not exist".
 */
function buildCore() {
  console.log(`[${logPrefix}] building the standalone core`);
  const child = start("build:core", "pnpm", ["--filter", "@promi/core", "exec", "vite", "build"], {
    oneShot: true,
  });
  return new Promise((resolveBuild) => {
    child.once("exit", (code) => {
      if (code === 0) {
        resolveBuild();
        return;
      }
      console.error(`[${logPrefix}] core build failed with code ${code}`);
      stopAll(code ?? 1);
    });
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stopAll(0));
}

console.log(`[${logPrefix}] app stdout and crashes → ${LOG}`);

if (!productionMode) {
  await buildCore();
  console.log(`[${logPrefix}] watching the standalone core and extensions`);
  start("watch:core", "pnpm", [
    "--filter",
    "@promi/core",
    "exec",
    "vite",
    "build",
    "--watch",
  ]);
}

start(
  "electron",
  "pnpm",
  hmr ? ["exec", "electron-vite", "dev"] : ["exec", "electron", "."],
  { toLog: true },
);
runtimeRegistration.markRunning();
