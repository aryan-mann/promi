/**
 * Product identity and on-disk profile defaults.
 *
 * Everything in this file is a deliberate single definition point. The app is expected to
 * outlive its own name, so the profile directory is expressed once here rather than being
 * rebuilt ad hoc wherever a file needs to be written.
 */

export const APP_ID = "com.promi";

export const APP_NAME = "Promi";

/**
 * Name of the profile root directory, resolved relative to the user's home directory.
 *
 * This is the only place a product-specific directory name may be written. Renaming the
 * profile root (for example to `.south`) is intentionally a one-line change, and
 * `createAppPaths` derives every other location from it.
 */
export const APP_HOME_DIRNAME = ".promi";

/** Default profile used by repository development launchers. */
export const DEVELOPMENT_APP_HOME_DIRNAME = `${APP_HOME_DIRNAME}-dev`;

/** Shared workspace root used as every regular chat's current working directory. */
export const SHARED_WORKSPACE_DIRNAME = ".agents";

/** Shared workspace root used by repository development launchers. */
export const DEVELOPMENT_SHARED_WORKSPACE_DIRNAME = `${SHARED_WORKSPACE_DIRNAME}-dev`;

/**
 * Version of the on-disk profile layout.
 *
 * Bump this when the directory structure changes in a way that needs migration, so the app
 * can detect and upgrade older profiles instead of silently misreading them.
 */
export const PROFILE_SCHEMA_VERSION = 1;

/**
 * Environment overrides, primarily for development and tests.
 *
 * These exist so a developer can run a throwaway profile without touching their real one,
 * and so tests never depend on the machine's actual home directory.
 */
export const ENV_PROFILE_HOME = "PROMI_PROFILE_HOME";
export const ENV_SHARED_AGENTS_DIR = "PROMI_SHARED_AGENTS_DIR";
export const ENV_RUNTIME_MANIFEST = "PROMI_RUNTIME_MANIFEST";
export const ENV_RUNTIME_REGISTRY_DIR = "PROMI_RUNTIME_REGISTRY_DIR";
export const ENV_PROFILE_DIRNAME = "PROMI_PROFILE_DIRNAME";

/**
 * Path-delimited exclusive list of plugin roots. Each immediate child is an Agent Plugin or a
 * collection of them; setting it replaces the standard roots and turns local plugins off.
 */
export const ENV_PLUGIN_DIRS = "PROMI_PLUGIN_DIRS";

/** Stable presentation environment selected by the process that launches the core. */
export const ENV_OPERATING_ENVIRONMENT = "PROMI_OPERATING_ENVIRONMENT";
