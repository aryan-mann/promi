import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createAppPaths } from "@promi/config";
import { claimNativeProfile } from "../prompts/profile.js";

// Importing this minimal entry is inert: only an explicit parent call acquires a lease.
export { acquireNativeLauncherProfile } from "../prompts/profile.js";
export function nativeLauncherPaths() { return createAppPaths(); }

// Keep the bare child format-only workflow; its exit is never parent authority.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const lock = claimNativeProfile(createAppPaths());
    lock.release();
  } catch {
    process.stderr.write("Native profile preparation refused. Use a fresh native profile or inspect ownership while Promi is stopped. No stores were opened.\n");
    process.exitCode = 1;
  }
}
