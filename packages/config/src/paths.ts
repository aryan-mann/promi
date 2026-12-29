import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  APP_HOME_DIRNAME,
  ENV_PLUGIN_DIRS,
  ENV_PROFILE_DIRNAME,
  ENV_PROFILE_HOME,
  ENV_RUNTIME_REGISTRY_DIR,
  ENV_SHARED_AGENTS_DIR,
  SHARED_WORKSPACE_DIRNAME,
} from "./constants.js";

/**
 * Every filesystem location the application is allowed to read or write.
 *
 * Pi normally keeps its state in `~/.pi/agent`, which is shared with the user's Pi CLI.
 * This app deliberately owns an isolated profile instead, so experimenting here can never
 * corrupt a working CLI setup. Collecting the paths in one resolved object (rather than
 * joining strings at each call site) is what makes that isolation checkable.
 */
export interface AppPaths {
  /** Home directory the profile was resolved against. */
  readonly home: string;
  /** Profile root, e.g. `~/.promi`. */
  readonly root: string;
  /**
   * Directory handed to Pi as its `agentDir`.
   *
   * Pi derives `sessions/`, `extensions/`, `settings.json`, `models.json`, `auth.json` and
   * `AGENTS.md` from this single value, which is why pointing it inside our profile root is
   * sufficient to redirect all Pi state.
   */
  readonly agentDir: string;
  readonly sessionsDir: string;
  /** Session root owned by the normal Pi CLI and used only as an import source. */
  readonly piCliSessionsDir: string;
  readonly extensionsDir: string;
  /** Promi-owned skills, separate from Pi's private agent directory. */
  readonly skillsDir: string;
  /** Core user-owned instructions read before any other work in a new chat. */
  readonly startOfChatSkillDir: string;
  readonly startOfChatSkillFile: string;
  /** Built-in skill that manages durable shared task folders. */
  readonly taskWorkspaceSkillDir: string;
  readonly taskWorkspaceSkillFile: string;
  /** Built-in skill that delegates long-running and visually useful processes to Herdr. */
  readonly backgroundProcessesSkillDir: string;
  readonly backgroundProcessesSkillFile: string;
  readonly cliPartnersSkillDir: string;
  readonly developmentProjectSkillFile: string;
  readonly designSkillFile: string;
  readonly cliPartnersSkillFile: string;
  /** Retired built-in skill location, retained only for migration to promi://dev/. */
  readonly promiDevSkillDir: string;
  readonly promiDevSkillFile: string;
  /** Shared root for the cross-application workspace, artifacts, and user-owned skills. */
  readonly sharedAgentsDir: string;
  /** Filesystem-backed project coordinators and threads. */
  readonly projectsDir: string;
  /** User-owned Agent Skills shared with other compatible applications. */
  readonly sharedSkillsDir: string;
  /** User-owned prompt templates (`/name` commands) shared with other compatible applications. */
  readonly sharedPromptsDir: string;
  /** Profile-private prompt templates, which Pi loads from its agent directory. */
  readonly promptsDir: string;
  readonly authFile: string;
  /** Encrypted named credentials, never model-visible shared state. */
  readonly vaultFile: string;
  readonly modelsFile: string;
  /** Canonical MCP adapter configuration, including Agent Plugin paths and overlays; not native mcp.json. */
  readonly mcpFile: string;
  readonly settingsFile: string;
  readonly agentsFile: string;
  /**
   * Default working directory for chats.
   *
   * Chats are conversations rather than checkouts, so they share one predictable,
   * permanently trusted workspace rather than inheriting the app bundle or repository.
   */
  readonly workspaceDir: string;
  /** User-facing files created by chats, shared across compatible agent applications. */
  readonly artifactsDir: string;
  /** Durable task plans shared by regular chats. */
  readonly tasksDir: string;
  readonly taskTemplateFile: string;
  /** User-owned checklist opened by the Todo canvas. */
  readonly todoFile: string;
  /** Previous chat workspace location, retained only for one-time migration. */
  readonly legacyWorkspaceDir: string;
  /** General profile-local product database. Pi's transcript storage remains separate. */
  readonly databaseFile: string;
  /** Native conversation truth. Never a JSONL fallback or model-visible state. */
  readonly nativeConversationsFile: string;
  readonly nativeRuntimeLockDir: string;
  readonly nativeModelsCacheFile: string;
  readonly nativeHistorySnapshotsDir: string;
  /** Model-visible durable state. This exact subtree may be trusted; the profile root must not be. */
  readonly stateDir: string;
  /** Shared local review discussions, intentionally readable and writable by assistants. */
  readonly reviewsDatabaseFile: string;
  /** Private, profile-local logical backups created before review schema migrations. */
  readonly reviewsBackupDir: string;
  /** Private, profile-local copies of `promi.sqlite` created before its schema migrations. */
  readonly databaseBackupDir: string;
  /** Atomic ownership claim preventing two cores from writing one profile. */
  readonly coreLockDir: string;
  /** Legacy source retained for one-time migration and manual recovery. */
  readonly chatIndexFile: string;
  /** Human-readable information the profile conversation has learned about the user. */
  readonly userInfoFile: string;
  /**
   * Previous structured profile, retained for one-time migration detection. A later onboarding
   * checklist also wrote here; that format is inert legacy data that Promi no longer reads.
   */
  readonly legacyOnboardingFile: string;
  /** Previous generated profile schema, retained only so migration can remove it. */
  readonly legacyOnboardingSchemaFile: string;
  /**
   * Source-backed context found through the user's connected tools.
   *
   * This stays separate from `user-info.md`: the user-info file holds personal preferences and
   * confirmed facts, while research retains useful source-backed detail and links.
   */
  readonly profileResearchFile: string;
  readonly preferencesFile: string;
  /** User-controlled product and sandbox configuration. */
  readonly configFile: string;
  /** Private, non-secret recovery metadata for incomplete chat-driven plugin setup. */
  readonly pluginSetupStateFile: string;
  /** Browser-host app names and icon colors, keyed by canonical origin (not a build slot). */
  readonly pwaIdentityDir: string;
  /**
   * Ordered plugin roots. Each immediate child is an Agent Plugin (it has `plugin.json`) or a
   * collection whose immediate children are Agent Plugins.
   */
  readonly agentPluginRoots: readonly string[];
  /**
   * Profile-owned local plugins: their copies, the `active/` discovery root (listed in
   * `agentPluginRoots` unless `PROMI_PLUGIN_DIRS` replaces the roots) and their record.
   */
  readonly managedPluginsDir: string;
  /** Private user approvals for isolated plugin pages; never model-visible state. */
  readonly pluginPageApprovalsFile: string;
  /** Plugins the user allowed to send composer messages as them; never model-visible state. */
  readonly composerSendApprovalsFile: string;
  /** Generated, validated runtime settings exposed to installed plugins. */
  readonly pluginConfigurationDir: string;
  /** Sources previously placed in Pi settings by the plugin materializer. */
  readonly pluginMaterializationFile: string;
  /** Agent Plugin paths and OAuth overlays previously materialized into MCP configuration. */
  readonly agentPluginMaterializationFile: string;
  /** Persisted additional directories the user has explicitly trusted. */
  readonly trustedDirectoriesFile: string;
  /** User-owned sandbox app source. Not a general write grant or a plugin discovery root. */
  readonly appsDir: string;
  /** Latest-state manifests for launcher-managed Promi instances. */
  readonly runtimeDir: string;
  readonly runtimeInstancesDir: string;
  /** Private per-chat registrations, caller tokens, logs, and state for temporary tool servers. */
  readonly temporaryToolsDir: string;
  readonly logsDir: string;
  readonly cacheDir: string;
  /** Cache root handed to provider extensions so they stop writing to `~/.pi/agent`. */
  readonly providerCacheDir: string;
}

export interface CreateAppPathsOptions {
  /** Home directory to resolve against. Injectable so tests never touch the real home. */
  readonly home?: string;
  /** Profile directory name. Defaults to {@link APP_HOME_DIRNAME}. */
  readonly baseDirName?: string;
  /** Environment used for override lookup. Defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Resolve the profile root, honouring explicit arguments before environment overrides.
 *
 * An absolute `PROMI_PROFILE_HOME` is treated as the profile root itself rather than a
 * home directory, so a developer can point the app at a scratch directory in one step.
 */
function resolveRoot(options: CreateAppPathsOptions): { home: string; root: string } {
  const env = options.env ?? process.env;
  const overrideHome = env[ENV_PROFILE_HOME]?.trim();
  const baseDirName = options.baseDirName ?? (env[ENV_PROFILE_DIRNAME]?.trim() || APP_HOME_DIRNAME);

  if (options.home === undefined && overrideHome) {
    const absolute = isAbsolute(overrideHome) ? overrideHome : resolve(overrideHome);
    return { home: absolute, root: absolute };
  }

  const home = resolve(options.home ?? homedir());
  return { home, root: join(home, baseDirName) };
}

function resolveRuntimeRegistryDirectory(
  env: Readonly<Record<string, string | undefined>>,
  profileRoot: string,
): string {
  const override = env[ENV_RUNTIME_REGISTRY_DIR]?.trim();
  if (!override) return join(profileRoot, "runtime", "instances");
  return resolve(override);
}

function resolveSharedAgentsDirectory(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  const override = env[ENV_SHARED_AGENTS_DIR]?.trim();
  if (!override) return join(home, SHARED_WORKSPACE_DIRNAME);
  return resolve(override);
}

/**
 * Build the complete set of application paths.
 *
 * The result is frozen because these values are effectively process-wide configuration:
 * a mutated path would silently move state on disk and defeat the isolation guarantee.
 */
export function createAppPaths(options: CreateAppPathsOptions = {}): AppPaths {
  const { home, root } = resolveRoot(options);
  assertTestProfileIsScratch(root);
  const env = options.env ?? process.env;
  const agentDir = join(root, "agent");
  const cacheDir = join(root, "cache");
  const skillsDir = join(root, "skills");
  const startOfChatSkillDir = join(skillsDir, "start-of-chat");
  const taskWorkspaceSkillDir = join(skillsDir, "task-workspace");
  const backgroundProcessesSkillDir = join(skillsDir, "background-processes");
  const cliPartnersSkillDir = join(skillsDir, "cli-partners");
  const promiDevSkillDir = join(skillsDir, "promi-dev");
  const stateDir = join(root, "state");
  const sharedAgentsDir = resolveSharedAgentsDirectory(env, home);
  const workspaceDir = join(sharedAgentsDir, "workspace");
  const tasksDir = join(workspaceDir, "tasks");
  const runtimeInstancesDir = resolveRuntimeRegistryDirectory(env, root);
  const managedPluginsDir = join(root, "plugins");
  const explicitPluginDirs = splitPathList(env[ENV_PLUGIN_DIRS]).map((path) => resolve(path));
  // A scratch profile scans only itself, so tests and probes never load machine-managed plugins.
  const agentPluginRoots = explicitPluginDirs.length > 0
    ? deduplicate(explicitPluginDirs)
    : Object.freeze([
        env[ENV_PROFILE_HOME]?.trim() ? root : join(home, ".well-known", "promi"),
        join(managedPluginsDir, "active"),
      ]);

  return Object.freeze({
    home,
    root,
    agentDir,
    sessionsDir: join(agentDir, "sessions"),
    piCliSessionsDir: join(home, ".pi", "agent", "sessions"),
    extensionsDir: join(agentDir, "extensions"),
    skillsDir,
    startOfChatSkillDir,
    startOfChatSkillFile: join(startOfChatSkillDir, "SKILL.md"),
    taskWorkspaceSkillDir,
    taskWorkspaceSkillFile: join(taskWorkspaceSkillDir, "SKILL.md"),
    backgroundProcessesSkillDir,
    backgroundProcessesSkillFile: join(backgroundProcessesSkillDir, "SKILL.md"),
    cliPartnersSkillDir,
    developmentProjectSkillFile: join(skillsDir, "development-project", "SKILL.md"),
    // Outside ordinary discovery: optional defaults are resolved after user and package skills.
    designSkillFile: join(skillsDir, ".design", "SKILL.md"),
    cliPartnersSkillFile: join(cliPartnersSkillDir, "SKILL.md"),
    promiDevSkillDir,
    promiDevSkillFile: join(promiDevSkillDir, "SKILL.md"),
    sharedAgentsDir,
    projectsDir: join(sharedAgentsDir, "projects"),
    sharedSkillsDir: join(sharedAgentsDir, "skills"),
    sharedPromptsDir: join(sharedAgentsDir, "prompts"),
    promptsDir: join(agentDir, "prompts"),
    authFile: join(agentDir, "auth.json"),
    vaultFile: join(root, "credentials.age.json"),
    modelsFile: join(agentDir, "models.json"),
    mcpFile: join(agentDir, "mcp-adapter.json"),
    settingsFile: join(agentDir, "settings.json"),
    agentsFile: join(agentDir, "AGENTS.md"),
    workspaceDir,
    artifactsDir: join(sharedAgentsDir, "artifacts"),
    tasksDir,
    taskTemplateFile: join(tasksDir, "template.md"),
    todoFile: join(tasksDir, "todo.md"),
    legacyWorkspaceDir: join(root, "workspace"),
    databaseFile: join(root, "promi.sqlite"),
    nativeConversationsFile: join(root, "conversations.v1.sqlite"),
    nativeRuntimeLockDir: join(root, "native-runtime.lock"),
    nativeModelsCacheFile: join(agentDir, "model-catalogue.v1.json"),
    nativeHistorySnapshotsDir: join(root, "history-snapshots"),
    stateDir,
    reviewsDatabaseFile: join(stateDir, "reviews.sqlite"),
    reviewsBackupDir: join(root, "backups", "reviews"),
    databaseBackupDir: join(root, "backups", "database"),
    coreLockDir: join(root, "core.lock"),
    chatIndexFile: join(root, "chats.json"),
    userInfoFile: join(root, "user-info.md"),
    legacyOnboardingFile: join(root, "onboarding.json"),
    legacyOnboardingSchemaFile: join(root, "onboarding.json.schema"),
    profileResearchFile: join(root, "profile-research.md"),
    preferencesFile: join(root, "preferences.json"),
    configFile: join(root, "config.json"),
    pluginSetupStateFile: join(root, "plugin-setups.json"),
    pwaIdentityDir: join(root, "pwa-identities"),
    agentPluginRoots,
    managedPluginsDir,
    pluginPageApprovalsFile: join(root, "plugin-page-approvals.json"),
    composerSendApprovalsFile: join(root, "composer-send-approvals.json"),
    pluginConfigurationDir: join(root, "plugin-config.d"),
    pluginMaterializationFile: join(root, "plugin-materialization.json"),
    agentPluginMaterializationFile: join(root, "agent-plugin-materialization.json"),
    trustedDirectoriesFile: join(root, "trusted-directories.json"),
    appsDir: join(root, "apps"),
    runtimeDir: dirname(runtimeInstancesDir),
    runtimeInstancesDir,
    temporaryToolsDir: join(root, "temporary-tools"),
    logsDir: join(root, "logs"),
    cacheDir,
    providerCacheDir: join(cacheDir, "providers"),
  });
}

function assertTestProfileIsScratch(profileRoot: string): void {
  if (process.env.VITEST !== "true") return;
  const temporaryRoot = resolve(tmpdir());
  const pathFromTemporaryRoot = relative(temporaryRoot, profileRoot);
  if (
    pathFromTemporaryRoot.length > 0 &&
    pathFromTemporaryRoot !== ".." &&
    !pathFromTemporaryRoot.startsWith(`..${sep}`) &&
    !isAbsolute(pathFromTemporaryRoot)
  ) {
    return;
  }
  throw new Error(
    `Tests must use a scratch Promi profile below ${temporaryRoot}; refused ${profileRoot}`,
  );
}

function splitPathList(value: string | undefined): string[] {
  return (value ?? "")
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function deduplicate(paths: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(paths)]);
}

/**
 * App-owned directories that must exist before Pi or the app writes anything.
 * Shared skills and prompts are optional, externally managed discovery roots, not
 * writable materialization targets. Their readers retain their own boundary checks.
 *
 * Returned as data instead of being created here so this module stays free of side effects
 * and remains trivially testable.
 */
export function requiredDirectories(paths: AppPaths): readonly string[] {
  return [
    paths.root,
    paths.agentDir,
    paths.sessionsDir,
    paths.extensionsDir,
    paths.promptsDir,
    paths.skillsDir,
    paths.taskWorkspaceSkillDir,
    paths.backgroundProcessesSkillDir,
    paths.cliPartnersSkillDir,
    paths.stateDir,
    paths.runtimeInstancesDir,
    paths.workspaceDir,
    paths.artifactsDir,
    paths.tasksDir,
    paths.logsDir,
    paths.cacheDir,
    paths.providerCacheDir,
    paths.pluginConfigurationDir,
  ];
}
