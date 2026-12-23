/** Pure fixed-target resolution; no filesystem reads, claims or ambient environment. */
import { createAppPaths, type AppPaths } from "@promi/config";
import { isAbsolute, join, relative, resolve } from "node:path";
const refuse = () => new Error("Exact private stage target required");
function absolute(path: string): void {
  if (!isAbsolute(path) || resolve(path) !== path) throw refuse();
}
export function assertHumanPrivatePaths(paths: AppPaths, requestedRoot: string): void {
  absolute(requestedRoot);
  if (paths.root !== requestedRoot || paths.agentDir !== join(requestedRoot, "agent")
    || paths.coreLockDir !== join(requestedRoot, "core.lock")
    || paths.vaultFile !== join(requestedRoot, "credentials.age.json")
    || paths.configFile !== join(requestedRoot, "config.json")
    || paths.authFile !== join(requestedRoot, "agent", "auth.json")
    || paths.modelsFile !== join(requestedRoot, "agent", "models.json")
    || paths.databaseFile !== join(requestedRoot, "promi.sqlite")
    || paths.nativeConversationsFile !== join(requestedRoot, "conversations.v1.sqlite")
    || paths.nativeModelsCacheFile !== join(requestedRoot, "agent", "model-catalogue.v1.json")) throw refuse();
}
export function humanPrivatePaths(root: string, home: string): AppPaths {
  absolute(root); absolute(home);
  // Actual resolver: explicit home suppresses PROMI_PROFILE_HOME. Explicit baseDirName
  // is therefore the relative host-to-target path, NEVER the default profile dirname.
  const paths = createAppPaths({ home, baseDirName: relative(home, root), env: { PROMI_PROFILE_HOME: root } });
  assertHumanPrivatePaths(paths, root);
  if (paths.home !== home) throw refuse();
  return paths;
}
