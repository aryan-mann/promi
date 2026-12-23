import { tmpdir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { APP_HOME_DIRNAME, SHARED_WORKSPACE_DIRNAME } from "./constants.js";
import { createAppPaths, requiredDirectories } from "./paths.js";

const FAKE_HOME = join(tmpdir(), "promi-fake-home");

function isSharedAgentPath(value: string): boolean {
  const root = `${FAKE_HOME}/${SHARED_WORKSPACE_DIRNAME}`;
  return value === root || value.startsWith(`${root}/`);
}

describe("createAppPaths", () => {
  it("roots product state under the profile directory", () => {
    const paths = createAppPaths({ home: FAKE_HOME, env: {} });

    expect(paths.root).toBe(`${FAKE_HOME}/${APP_HOME_DIRNAME}`);
    for (const [name, value] of Object.entries(paths)) {
      if (Array.isArray(value)) continue;
      if (
        name === "piCliSessionsDir" ||
        value === paths.home ||
        isSharedAgentPath(value)
      ) continue;
      expect(value.startsWith(paths.root)).toBe(true);
    }
  });

  it("uses the shared agents workspace for regular chats", () => {
    const paths = createAppPaths({ home: FAKE_HOME, env: {} });

    expect(paths.sharedAgentsDir).toBe(`${FAKE_HOME}/${SHARED_WORKSPACE_DIRNAME}`);
    expect(paths.workspaceDir).toBe(`${FAKE_HOME}/${SHARED_WORKSPACE_DIRNAME}/workspace`);
    expect(paths.artifactsDir).toBe(`${FAKE_HOME}/${SHARED_WORKSPACE_DIRNAME}/artifacts`);
    expect(paths.sharedSkillsDir).toBe(
      `${FAKE_HOME}/${SHARED_WORKSPACE_DIRNAME}/skills`,
    );
    expect(paths.sharedPromptsDir).toBe(
      `${FAKE_HOME}/${SHARED_WORKSPACE_DIRNAME}/prompts`,
    );
    expect(paths.tasksDir).toBe(`${paths.workspaceDir}/tasks`);
    expect(paths.taskTemplateFile).toBe(`${paths.tasksDir}/template.md`);
    expect(paths.todoFile).toBe(`${paths.tasksDir}/todo.md`);
    expect(paths.legacyWorkspaceDir).toBe(`${paths.root}/workspace`);
    expect(paths.stateDir).toBe(`${paths.root}/state`);
    expect(paths.reviewsDatabaseFile).toBe(`${paths.stateDir}/reviews.sqlite`);
    expect(paths.reviewsBackupDir).toBe(`${paths.root}/backups/reviews`);
    expect(paths.databaseBackupDir).toBe(`${paths.root}/backups/database`);
    expect(paths.coreLockDir).toBe(`${paths.root}/core.lock`);
  });

  it("allows shared agents and runtime discovery to move independently", () => {
    const paths = createAppPaths({
      home: FAKE_HOME,
      env: {
        PROMI_SHARED_AGENTS_DIR: `${FAKE_HOME}/.agents-dev`,
        PROMI_RUNTIME_REGISTRY_DIR: `${FAKE_HOME}/.promi/runtime/instances`,
      },
    });

    expect(paths.root).toBe(`${FAKE_HOME}/${APP_HOME_DIRNAME}`);
    expect(paths.sharedAgentsDir).toBe(`${FAKE_HOME}/.agents-dev`);
    expect(paths.workspaceDir).toBe(`${FAKE_HOME}/.agents-dev/workspace`);
    expect(paths.artifactsDir).toBe(`${FAKE_HOME}/.agents-dev/artifacts`);
    expect(paths.runtimeInstancesDir).toBe(`${FAKE_HOME}/.promi/runtime/instances`);
  });

  it("keeps built-in skill paths in the product profile", () => {
    const paths = createAppPaths({ home: FAKE_HOME, env: {} });

    expect(paths.skillsDir).toBe(`${paths.root}/skills`);
    expect(paths.startOfChatSkillFile).toBe(
      `${paths.skillsDir}/start-of-chat/SKILL.md`,
    );
    expect(paths.taskWorkspaceSkillFile).toBe(
      `${paths.skillsDir}/task-workspace/SKILL.md`,
    );
    expect(paths.backgroundProcessesSkillFile).toBe(
      `${paths.skillsDir}/background-processes/SKILL.md`,
    );
  });

  it("points Pi at an app-owned agent directory instead of the shared CLI profile", () => {
    const paths = createAppPaths({ home: FAKE_HOME, env: {} });

    expect(paths.agentDir).toBe(`${paths.root}/agent`);
    expect(paths.authFile).toBe(`${paths.agentDir}/auth.json`);
    expect(paths.modelsFile).toBe(`${paths.agentDir}/models.json`);
    expect(paths.mcpFile).toBe(`${paths.agentDir}/mcp-adapter.json`);
    expect(paths.mcpFile).not.toBe(join(paths.agentDir, "mcp.json"));
    expect(paths.sessionsDir).toBe(`${paths.agentDir}/sessions`);
    expect(paths.piCliSessionsDir).toBe(`${FAKE_HOME}/.pi/agent/sessions`);
  });

  it("keeps user information and source-backed research in separate files", () => {
    const paths = createAppPaths({ home: FAKE_HOME, env: {} });

    expect(paths.userInfoFile).toBe(`${paths.root}/user-info.md`);
    expect(paths.legacyOnboardingFile).toBe(`${paths.root}/onboarding.json`);
    expect(paths.profileResearchFile).toBe(`${paths.root}/profile-research.md`);
    expect(paths.configFile).toBe(`${paths.root}/config.json`);
    expect(paths.runtimeInstancesDir).toBe(`${paths.root}/runtime/instances`);
  });

  it("never resolves into the user's Pi CLI directory", () => {
    const paths = createAppPaths({ home: FAKE_HOME, env: {} });

    for (const [name, value] of Object.entries(paths)) {
      if (Array.isArray(value)) continue;
      if (name === "piCliSessionsDir") continue;
      expect(value).not.toContain("/.pi/");
      expect(value.endsWith("/.pi")).toBe(false);
    }
  });

  it("relocates the whole profile when the directory name changes", () => {
    const paths = createAppPaths({ home: FAKE_HOME, baseDirName: ".south", env: {} });

    expect(paths.root).toBe(`${FAKE_HOME}/.south`);
    expect(paths.agentDir).toBe(`${FAKE_HOME}/.south/agent`);
    for (const value of Object.values(paths)) {
      if (Array.isArray(value)) continue;
      if (value === paths.home || isSharedAgentPath(value)) continue;
      expect(value).not.toContain(APP_HOME_DIRNAME);
    }
  });

  it("refuses a non-temporary profile while tests are running", () => {
    expect(() => createAppPaths({
      home: "/home/example",
      env: {},
    })).toThrow(/Tests must use a scratch Promi profile below/);
    for (const root of [
      tmpdir(),
      resolve(tmpdir(), "..", `${basename(tmpdir())}-not-scratch`),
    ]) {
      expect(() => createAppPaths({ env: { PROMI_PROFILE_HOME: root } }))
        .toThrow(/Tests must use a scratch Promi profile below/);
    }
  });

  it("treats an absolute profile home override as the profile root itself", () => {
    const root = join(tmpdir(), "scratch-profile");
    const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });

    expect(paths.root).toBe(root);
    expect(paths.agentDir).toBe(join(root, "agent"));
    expect(paths.agentPluginRoots).toEqual([root, join(root, "plugins", "active")]);
  });

  it("lets an explicit home argument win over the environment", () => {
    const paths = createAppPaths({
      home: FAKE_HOME,
      env: { PROMI_PROFILE_HOME: "/tmp/ignored" },
    });

    expect(paths.root).toBe(`${FAKE_HOME}/${APP_HOME_DIRNAME}`);
  });

  it("supports overriding the directory name through the environment", () => {
    const paths = createAppPaths({ home: FAKE_HOME, env: { PROMI_PROFILE_DIRNAME: ".south" } });

    expect(paths.root).toBe(`${FAKE_HOME}/.south`);
  });

  it("scans the well-known and local plugin roots unless PROMI_PLUGIN_DIRS replaces them", () => {
    const standard = createAppPaths({ home: FAKE_HOME, env: {} });
    const explicit = createAppPaths({
      home: FAKE_HOME,
      env: { PROMI_PLUGIN_DIRS: `/tmp/plugins-a${delimiter}/tmp/plugins-b${delimiter}/tmp/plugins-a` },
    });

    expect(standard.pluginConfigurationDir).toBe(`${standard.root}/plugin-config.d`);
    expect(standard.agentPluginRoots).toEqual([`${FAKE_HOME}/.well-known/promi`, `${standard.root}/plugins/active`]);
    expect(explicit.agentPluginRoots).toEqual(["/tmp/plugins-a", "/tmp/plugins-b"]);
  });

  it("freezes the result so paths cannot drift at runtime", () => {
    const paths = createAppPaths({ home: FAKE_HOME, env: {} });

    expect(Object.isFrozen(paths)).toBe(true);
    expect(() => {
      (paths as { root: string }).root = "/somewhere/else";
    }).toThrow();
  });

  it("lists the profile and shared workspace as creatable directories", () => {
    const paths = createAppPaths({ home: FAKE_HOME, env: {} });
    const directories = requiredDirectories(paths);

    expect(directories).toContain(paths.root);
    expect(directories).toContain(paths.sessionsDir);
    expect(directories).toContain(paths.workspaceDir);
    expect(directories).toContain(paths.artifactsDir);
    expect(directories).toContain(paths.tasksDir);
    expect(directories).toContain(paths.skillsDir);
    expect(directories).toContain(paths.taskWorkspaceSkillDir);
    expect(directories).toContain(paths.backgroundProcessesSkillDir);
    expect(directories).toContain(paths.stateDir);
    expect(directories).not.toContain(paths.promiDevSkillDir);
    expect(directories).toContain(paths.runtimeInstancesDir);
    expect(directories).toContain(paths.promptsDir);
    expect(directories).not.toContain(paths.sharedSkillsDir);
    expect(directories).not.toContain(paths.sharedPromptsDir);
    expect(directories).toContain(paths.pluginConfigurationDir);
    for (const directory of directories) {
      if (isSharedAgentPath(directory)) continue;
      expect(directory.startsWith(paths.root)).toBe(true);
    }
  });
});
