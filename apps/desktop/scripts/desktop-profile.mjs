import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { passwordProfileRoot } from "./password-auth.mjs";

// The installed app owns a stable profile outside the signed bundle. Never
// silently switch away from an explicitly selected (possibly locked) profile.
export function selectDesktopProfile(userData, env = process.env) {
  if (!env.PROMI_PROFILE_HOME?.trim() && !env.PROMI_PROFILE_DIRNAME?.trim()) {
    env.PROMI_PROFILE_HOME = join(userData, "profile");
  }
  return passwordProfileRoot(env);
}

// Use the packaged core's format and ownership checks before any password,
// settings or log writes. The parent keeps the lease across core restarts.
export async function claimDesktopProfile(userData, dist) {
  const root = selectDesktopProfile(userData);
  const entry = pathToFileURL(join(dist, "prepare-native-profile.mjs")).href;
  const owner = await import(/* @vite-ignore */ entry);
  const paths = owner.nativeLauncherPaths();
  if (paths.root !== root) throw new Error("Desktop profile paths disagree");
  return owner.acquireNativeLauncherProfile(paths);
}
