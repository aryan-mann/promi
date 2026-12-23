import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import {
  APP_HOME_DIRNAME,
  DEVELOPMENT_APP_HOME_DIRNAME,
  DEVELOPMENT_SHARED_WORKSPACE_DIRNAME,
  ENV_PROFILE_DIRNAME,
  ENV_PROFILE_HOME,
  ENV_RUNTIME_REGISTRY_DIR,
  ENV_SHARED_AGENTS_DIR,
  SHARED_WORKSPACE_DIRNAME,
} from "../../../packages/config/src/constants.ts";

/**
 * Give repository development launchers one isolated profile while keeping their runtime
 * manifests visible to the stable production control conversation.
 */
export function configureDevelopmentProfile(env = process.env, options = {}) {
  const home = resolve(options.home ?? homedir());
  const explicitProfileHome = env[ENV_PROFILE_HOME]?.trim();
  const explicitProfileDirname = env[ENV_PROFILE_DIRNAME]?.trim();
  const hasExplicitProfile = Boolean(explicitProfileHome || explicitProfileDirname);

  if (!hasExplicitProfile) {
    env[ENV_PROFILE_DIRNAME] = DEVELOPMENT_APP_HOME_DIRNAME;
    if (!env[ENV_SHARED_AGENTS_DIR]?.trim()) {
      env[ENV_SHARED_AGENTS_DIR] = join(home, DEVELOPMENT_SHARED_WORKSPACE_DIRNAME);
    }
    if (!env[ENV_RUNTIME_REGISTRY_DIR]?.trim()) {
      env[ENV_RUNTIME_REGISTRY_DIR] = join(home, APP_HOME_DIRNAME, "runtime", "instances");
    }
  }

  const configuredProfileHome = env[ENV_PROFILE_HOME]?.trim();
  const profileRoot = configuredProfileHome
    ? resolve(configuredProfileHome)
    : join(home, env[ENV_PROFILE_DIRNAME]?.trim() || DEVELOPMENT_APP_HOME_DIRNAME);
  const productionProfileRoot = join(home, APP_HOME_DIRNAME);
  if (
    hasExplicitProfile &&
    canonicalExistingPath(profileRoot) === canonicalExistingPath(productionProfileRoot)
  ) {
    throw new Error(
      `Development launch refused the production Promi profile ${productionProfileRoot}. ` +
      `Use the default ${DEVELOPMENT_APP_HOME_DIRNAME} profile or an explicit scratch directory.`,
    );
  }

  return {
    profileRoot,
    sharedAgentsDirectory:
      env[ENV_SHARED_AGENTS_DIR]?.trim() ||
      join(configuredProfileHome ? profileRoot : home, SHARED_WORKSPACE_DIRNAME),
    runtimeRegistryDirectory:
      env[ENV_RUNTIME_REGISTRY_DIR]?.trim() || join(profileRoot, "runtime", "instances"),
  };
}

function canonicalExistingPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}
