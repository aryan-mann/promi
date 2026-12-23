import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { passwordProfileRoot } from "./password-auth.mjs";
import { retainNativeLauncher } from "./native-launcher-session.mjs";
export { releaseNativeBrowserProfile, browserOwnsNativeLauncherSignals } from "./native-launcher-session.mjs";
let ownerLoad;

/** Run before ANY password, registry, lifecycle or PWA profile writes. No bypass flag.
 * Retains the actual compiled owner's launcher lease in THIS parent process. Repeated
 * CLI/browser hooks reuse it only for the unchanged profile/shared/registry scope. */
export async function prepareNativeBrowserProfile(workspaceRoot) {
  // Match the browser's stricter absolute-profile resolver before building or claiming.
  passwordProfileRoot();
  const entry = join(workspaceRoot, "packages/core/dist/prepare-native-profile.mjs");
  const env = { ...process.env };
  delete env.PROMI_PASSWORD; // The format owner never needs a login password.
  if (!existsSync(entry)) {
    if (existsSync(join(workspaceRoot, "RELEASE.json")) ||
        !existsSync(join(workspaceRoot, "pnpm-workspace.yaml"))) {
      throw new Error("Missing native profile preparation entry; reinstall a complete compiled distribution.");
    }
    // Clean source checkouts still need compiled core entries. No install, renderer,
    // desktop build, application boot or profile write is part of this prerequisite.
    await run("pnpm", ["--filter", "@promi/core", "build"], workspaceRoot, env,
      "Core build prerequisite failed before native profile preparation");
    if (!existsSync(entry)) throw new Error("Core build did not emit native profile preparation entry");
  }
  ownerLoad ??= import(pathToFileURL(entry).href);
  try {
    return retainNativeLauncher(await ownerLoad, workspaceRoot);
  } catch {
    throw new Error("Native launcher admission refused before metadata writes. Another launch or a transient format probe may own this profile; no launch was queued. Retry after it stops, or inspect ownership while stopped.");
  }
}

function run(command, args, cwd, env, failure) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "ignore", "inherit"] });
    child.once("error", () => reject(new Error(failure)));
    // Wait for actual exit and closed descriptors before password writes/core handoff.
    child.once("close", (code, signal) => {
      if (code === 0 && signal === null) resolve();
      else reject(new Error(failure));
    });
  });
}
