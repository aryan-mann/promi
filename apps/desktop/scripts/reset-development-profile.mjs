import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { configureDevelopmentProfile } from "./development-profile.mjs";

/**
 * Delete the isolated development profile, and with --workspace its shared workspace too.
 *
 * Idempotent: missing directories are already clean. It never starts Promi, and it refuses while a
 * live core holds the profile lock, because deleting databases under a running core corrupts them.
 */
const { profileRoot, sharedAgentsDirectory } = configureDevelopmentProfile();
const targets = [
  profileRoot,
  ...(process.argv.slice(2).includes("--workspace") ? [sharedAgentsDirectory] : []),
];

const owner = liveLockOwner(join(profileRoot, "core.lock"));
if (owner !== undefined) {
  console.error(
    `Promi is still running with ${profileRoot} (process ${String(owner)}). ` +
    "Stop the development instance, then run pnpm dev:reset again.",
  );
  process.exit(1);
}

for (const target of targets) {
  if (!existsSync(target)) {
    console.log(`Already clean: ${target}`);
    continue;
  }
  rmSync(target, { recursive: true, force: true });
  console.log(`Removed ${target}`);
}

function liveLockOwner(lockDirectory) {
  let pid;
  try {
    pid = JSON.parse(readFileSync(join(lockDirectory, "owner.json"), "utf8")).pid;
  } catch {
    return undefined;
  }
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  try {
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    return error?.code === "EPERM" ? pid : undefined;
  }
}
