import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { createAppPaths, requiredDirectories } from "@promi/config";
import { afterEach, describe, expect, it } from "vitest";

import {
  deriveImplicitToolingDirectories,
  TrustedDirectories,
} from "../src/core/filesystem/trusted-directories.js";

describe("trusted directories", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function setup() {
    const home = mkdtempSync(join(tmpdir(), "prom-trusted-"));
    roots.push(home);
    const paths = createAppPaths({ home, env: {} });
    for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
    return { home, paths, trusted: new TrustedDirectories(paths) };
  }

  it("refuses grants written by a newer Promi instead of dropping and overwriting them", () => {
    const { paths } = setup();
    const newer = `${JSON.stringify({ version: 3, directories: [{ path: "/tmp", access: "read", scope: "future" }] })}\n`;
    writeFileSync(paths.trustedDirectoriesFile, newer);
    expect(() => new TrustedDirectories(paths).snapshot()).toThrow(/written by a newer Promi \(format version 3; this Promi reads up to 2\)/);
    expect(readFileSync(paths.trustedDirectoriesFile, "utf8")).toBe(newer);
  });

  it("always exposes product-owned workspace, artifact, state, and skill roots", () => {
    const { paths, trusted } = setup();

    expect(trusted.snapshot()).toEqual({
      workspaceDirectory: paths.workspaceDir,
      includedDirectories: expect.arrayContaining([
        { path: realpathSync(paths.workspaceDir), access: "read-write" },
        { path: realpathSync(paths.skillsDir), access: "read" },
      ]),
      trustedDirectories: [],
    });
    expect(paths.workspaceDir).toContain("/.agents/workspace");
    expect(paths.artifactsDir).toContain("/.agents/artifacts");
    expect(trusted.readRoots()).toEqual(
      expect.arrayContaining([
        realpathSync(paths.workspaceDir),
        realpathSync(paths.artifactsDir),
        realpathSync(paths.stateDir),
        realpathSync(paths.skillsDir),
        realpathSync(paths.sharedAgentsDir),
        realpathSync(paths.runtimeInstancesDir),
      ]),
    );
    expect(trusted.writeRoots()).toContain(realpathSync(paths.artifactsDir));
    expect(trusted.writeRoots()).toContain(realpathSync(paths.stateDir));
    expect(trusted.writeRoots()).not.toContain(realpathSync(paths.skillsDir));
    expect(trusted.writeRoots()).not.toContain(realpathSync(paths.sharedAgentsDir));
    expect(trusted.writeRoots()).not.toContain(realpathSync(paths.runtimeInstancesDir));
    // Installed local plugin copies are readable (skills, references) once one exists, never writable.
    const installed = paths.managedPluginsDir;
    expect(trusted.readRoots()).not.toContain(installed);
    mkdirSync(installed, { recursive: true });
    expect(trusted.readRoots()).toContain(realpathSync(installed));
    expect(trusted.writeRoots()).not.toContain(realpathSync(installed));
    expect(trusted.policy("chat-1", () => []).listedRoots())
      .not.toContain(realpathSync(paths.sharedAgentsDir));

    trusted.add(paths.artifactsDir, "read");
    expect(trusted.snapshot().trustedDirectories).toEqual([]);

    const generated = join(paths.artifactsDir, "generated");
    mkdirSync(generated);
    expect(trusted.prepareOverlay([], {
      add: [{ path: generated, access: "read-write" }],
    }).next).toEqual([]);
  });

  it.skipIf(!existsSync(tmpdir()))(
    "implicitly trusts the system temp directory unless it would expose a temporary Promi profile",
    () => {
      const home = mkdtempSync(join(tmpdir(), "prom-temp-trust-"));
      roots.push(home);
      const paths = createAppPaths({ home, env: {} });
      for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
      const systemTemp = realpathSync(tmpdir());

      expect(new TrustedDirectories(paths).readRoots()).not.toContain(systemTemp);

      const productionLikePaths = { ...paths, root: "/home/promi-test/.promi" };
      const productionLike = new TrustedDirectories(productionLikePaths);
      expect(productionLike.readRoots()).toContain(systemTemp);
      expect(productionLike.writeRoots()).toContain(systemTemp);
    },
  );

  it("derives every absolute PATH entry and promotes user toolchain capsules", () => {
    const home = "/home/example";

    expect(deriveImplicitToolingDirectories(home, [
      `${home}/.local/bin`,
      `${home}/.local/share/pnpm`,
      `${home}/.cargo/bin`,
      `${home}/.nvm/versions/node/v24.15.0/bin`,
      `${home}/custom/bin`,
      "/usr/bin",
      "relative/bin",
    ].join(delimiter))).toEqual([
      `${home}/.local`,
      `${home}/.cargo`,
      `${home}/.rustup`,
      `${home}/.nvm/versions/node/v24.15.0`,
      `${home}/custom/bin`,
      "/usr/bin",
    ]);
  });

  it("exposes implicit PATH tooling to the model as read-only without persisting it", () => {
    const { home, paths } = setup();
    const localBin = join(home, ".local", "bin");
    const localRuntime = join(home, ".local", "share", "uv", "python");
    const customBin = join(home, "custom", "bin");
    const uv = join(localBin, "uv");
    const runtime = join(localRuntime, "python");
    const custom = join(customBin, "custom-tool");
    mkdirSync(localBin, { recursive: true });
    mkdirSync(localRuntime, { recursive: true });
    mkdirSync(customBin, { recursive: true });
    writeFileSync(uv, "uv");
    writeFileSync(runtime, "python");
    writeFileSync(custom, "custom");

    const trusted = new TrustedDirectories(paths, {
      PATH: [localBin, customBin, join(home, "missing", "bin")].join(delimiter),
    });
    const policy = trusted.policy("chat-1", () => []);

    expect(policy.describe().implicitReadOnlyDirectories).toEqual([
      realpathSync(join(home, ".local")),
      realpathSync(customBin),
    ]);
    expect(trusted.snapshot().trustedDirectories).toEqual([]);
    expect(policy.listedRoots()).not.toContain(realpathSync(join(home, ".local")));
    expect(policy.listedRoots()).not.toContain(realpathSync(customBin));
    expect(trusted.resolveTrustedPath(uv)).toBe(realpathSync(uv));
    expect(trusted.resolveTrustedPath(runtime)).toBe(realpathSync(runtime));
    expect(trusted.resolveTrustedPath(custom)).toBe(realpathSync(custom));
    expect(() => trusted.resolveTrustedPath(uv, "write")).toThrow(/not writable/);
    expect(() => policy.resolveWritablePath(join(localBin, "new-tool"))).toThrow(/not writable/);

    trusted.add(join(home, ".local"), "read-write");
    expect(trusted.snapshot().trustedDirectories).toEqual([
      { path: realpathSync(join(home, ".local")), access: "read-write" },
    ]);
    expect(new TrustedDirectories(paths, { PATH: localBin }).writeRoots()).toContain(
      realpathSync(join(home, ".local")),
    );
  });

  it("reads machine-level Promi plugins by default without fixing their access", () => {
    const { home, paths } = setup();
    const discovery = join(home, ".well-known", "promi");
    const skill = join(discovery, "promi-plugins", "skills", "example", "SKILL.md");
    mkdirSync(join(discovery, "promi-plugins", "skills", "example"), { recursive: true });
    writeFileSync(skill, "# Example");
    const trusted = new TrustedDirectories(paths, { PATH: "" });
    const policy = trusted.policy("chat-1", () => []);

    expect(trusted.resolveTrustedPath(skill)).toBe(realpathSync(skill));
    expect(() => trusted.resolveTrustedPath(skill, "write")).toThrow(/not writable/);
    expect(policy.describe().implicitReadOnlyDirectories).toEqual([realpathSync(discovery)]);
    expect(trusted.snapshot().trustedDirectories).toEqual([]);
    expect(policy.listedRoots()).not.toContain(realpathSync(discovery));

    // An explicit user grant on the same root still applies, including write access.
    trusted.add(discovery, "read-write");
    expect(trusted.snapshot().trustedDirectories).toEqual([
      { path: realpathSync(discovery), access: "read-write" },
    ]);
    expect(new TrustedDirectories(paths, { PATH: "" }).writeRoots()).toContain(realpathSync(discovery));
  });

  it("never grants plugin discovery that would expose a scratch profile", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-trusted-scratch-"));
    roots.push(root);
    const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
    for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
    writeFileSync(paths.authFile, "{}");
    expect(paths.agentPluginRoots).toEqual([paths.root, join(paths.root, "plugins", "active")]);
    const trusted = new TrustedDirectories(paths, { PATH: "" });

    expect(trusted.policy("chat-1", () => []).describe().implicitReadOnlyDirectories).toEqual([]);
    expect(() => trusted.resolveTrustedPath(paths.authFile)).toThrow();
  });

  it("canonicalizes, persists, and removes additional directories", () => {
    const { home, paths, trusted } = setup();
    const project = join(home, "projects", "example");
    mkdirSync(project, { recursive: true });

    trusted.add(project);
    expect(new TrustedDirectories(paths).snapshot().trustedDirectories).toEqual([
      { path: realpathSync(project), access: "read-write" },
    ]);

    trusted.remove(project);
    expect(new TrustedDirectories(paths).snapshot().trustedDirectories).toEqual([]);
  });

  it("migrates existing grants and updates read-only access in place", () => {
    const { home, paths } = setup();
    const project = join(home, "projects", "example");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      paths.trustedDirectoriesFile,
      JSON.stringify({ version: 1, directories: [project] }),
    );
    const migrated = new TrustedDirectories(paths);

    expect(migrated.snapshot().trustedDirectories).toEqual([
      { path: realpathSync(project), access: "read-write" },
    ]);

    migrated.add(project, "read");
    expect(migrated.readRoots()).toContain(realpathSync(project));
    expect(migrated.writeRoots()).not.toContain(realpathSync(project));
    expect(new TrustedDirectories(paths).snapshot().trustedDirectories).toEqual([
      { path: realpathSync(project), access: "read" },
    ]);
  });

  it("keeps an unreadable grants file, refuses changes, and sets it aside only on reset", () => {
    const { home, paths } = setup();
    const project = join(home, "projects", "example");
    mkdirSync(project, { recursive: true });
    const broken = `{"version": 2, "directories": [{"path": ${JSON.stringify(project)}, "access": "read"}`;
    writeFileSync(paths.trustedDirectoriesFile, broken);
    const trusted = new TrustedDirectories(paths);

    expect(trusted.snapshot().trustedDirectories).toEqual([]);
    expect(trusted.readRoots()).not.toContain(realpathSync(project));
    expect(trusted.unreadable()).toMatchObject({ file: "trusted-directories", path: paths.trustedDirectoriesFile });
    expect(() => trusted.add(project)).toThrow(/trusted-directories\.json could not be read/);
    expect(() => trusted.remove(project)).toThrow(/trusted-directories\.json could not be read/);
    expect(readFileSync(paths.trustedDirectoriesFile, "utf8")).toBe(broken);

    writeFileSync(paths.trustedDirectoriesFile, `${broken}]}`);
    trusted.reload();
    expect(trusted.unreadable()).toBeUndefined();
    expect(trusted.snapshot().trustedDirectories).toEqual([{ path: realpathSync(project), access: "read" }]);

    writeFileSync(paths.trustedDirectoriesFile, broken);
    trusted.reload();
    trusted.resetUnreadable(new Date("2026-10-13T12:00:00.000Z"));
    expect(trusted.unreadable()).toBeUndefined();
    expect(readFileSync(`${paths.trustedDirectoriesFile}.corrupt-2026-10-13T12-00-00-000Z`, "utf8")).toBe(broken);
    expect(trusted.snapshot().trustedDirectories).toEqual([]);
    trusted.add(project);
    expect(new TrustedDirectories(paths).snapshot().trustedDirectories).toEqual([
      { path: realpathSync(project), access: "read-write" },
    ]);
  });

  it("rejects relative, missing, and file paths", () => {
    const { home, trusted } = setup();
    const file = join(home, "file.txt");
    writeFileSync(file, "not a directory");

    expect(() => trusted.add("relative/path")).toThrow(/absolute/);
    expect(() => trusted.add(join(home, "missing"))).toThrow(/does not exist/);
    expect(() => trusted.add(file)).toThrow(/not a directory/);
  });

  it("allows existing paths within trusted roots and rejects escapes", () => {
    const { home, paths, trusted } = setup();
    const workspaceFile = join(paths.workspaceDir, "inside.txt");
    const artifactFile = join(paths.artifactsDir, "created.txt");
    const outsideFile = join(home, "outside.txt");
    writeFileSync(workspaceFile, "inside");
    writeFileSync(artifactFile, "created");
    writeFileSync(outsideFile, "outside");

    expect(trusted.resolveTrustedPath(workspaceFile)).toBe(realpathSync(workspaceFile));
    expect(trusted.resolveTrustedPath(artifactFile, "write")).toBe(realpathSync(artifactFile));
    expect(() => trusted.resolveTrustedPath(outsideFile)).toThrow(/outside the trusted directories/);
  });

  it("prepares and enforces a live per-chat trust overlay", () => {
    const { home, trusted } = setup();
    const project = join(home, "project");
    const file = join(project, "notes.txt");
    mkdirSync(project);
    writeFileSync(file, "notes");
    let chatDirectories: Array<{ path: string; access: "read" | "read-write" }> = [];
    const policy = trusted.policy("chat-1", () => chatDirectories);
    let notifications = 0;
    const unsubscribe = policy.subscribe(() => notifications += 1);

    const addition = trusted.prepareOverlay(chatDirectories, {
      add: [{ path: project, access: "read" }],
    });
    expect(addition.added).toEqual([{ path: realpathSync(project), access: "read" }]);
    chatDirectories = addition.next;
    trusted.notifySession("chat-1");
    expect(policy.resolveTrustedPath(file)).toBe(realpathSync(file));
    expect(() => policy.resolveTrustedPath(file, "write")).toThrow(/not writable/);
    expect(notifications).toBe(1);

    const upgrade = trusted.prepareOverlay(chatDirectories, {
      add: [{ path: project, access: "read-write" }],
    });
    chatDirectories = upgrade.next;
    trusted.notifySession("chat-1");
    expect(policy.resolveTrustedPath(file, "write")).toBe(realpathSync(file));
    expect(notifications).toBe(2);

    const removal = trusted.prepareOverlay(chatDirectories, { remove: [project] });
    expect(removal.removed).toEqual([
      { path: realpathSync(project), access: "read-write" },
    ]);
    chatDirectories = removal.next;
    trusted.notifySession("chat-1");
    expect(() => policy.resolveTrustedPath(file)).toThrow(/outside the trusted directories/);
    expect(notifications).toBe(3);
    unsubscribe();
  });

  it("trusts only the model-visible state subtree, not sibling profile data", () => {
    const { paths, trusted } = setup();
    writeFileSync(paths.reviewsDatabaseFile, "review state");
    writeFileSync(paths.configFile, "private profile data");

    expect(trusted.resolveTrustedPath(paths.reviewsDatabaseFile, "write")).toBe(
      realpathSync(paths.reviewsDatabaseFile),
    );
    expect(() => trusted.resolveTrustedPath(paths.configFile)).toThrow(
      /outside the trusted directories/,
    );
  });

  it.skipIf(process.platform === "win32")("rejects symlinks that leave a trusted root", () => {
    const { home, paths, trusted } = setup();
    const outside = join(home, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "outside");
    symlinkSync(outside, join(paths.workspaceDir, "escape"));
    symlinkSync(outside, join(paths.stateDir, "escape"));

    expect(() => trusted.resolveTrustedPath(join(paths.workspaceDir, "escape", "secret.txt"))).toThrow(
      /outside the trusted directories/,
    );
    expect(() => trusted.resolveTrustedPath(join(paths.stateDir, "escape", "secret.txt"))).toThrow(
      /outside the trusted directories/,
    );
    expect(() => trusted.policy("chat-1", () => []).resolveWritablePath(
      join(paths.stateDir, "escape", "created.txt"),
    )).toThrow(/not writable/);
  });
});
