import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppPaths } from "@promi/config";

import { coreProfileEnvironment } from "../../scripts/lifecycle-process.mjs";

let home: string | undefined;
afterEach(() => {
  vi.unstubAllEnvs();
  if (home) rmSync(home, { recursive: true, force: true });
  home = undefined;
});

function fakeHome() {
  home = mkdtempSync(join(tmpdir(), "promi-lifecycle-profile-"));
  vi.stubEnv("HOME", home);
  return home;
}

describe("supervised core profile selection", () => {
  it.each([".promi", ".custom-promi"])("preserves machine plugin discovery for %s", (dirname) => {
    const home = fakeHome();
    const env = { PROMI_PROFILE_DIRNAME: dirname };
    const original = createAppPaths({ env });
    const overrides = coreProfileEnvironment(original.root, false, env);
    expect(overrides).toEqual({});
    const supervised = createAppPaths({ env: { ...env, ...overrides } });
    expect(supervised).toEqual(original);
    expect(supervised.agentPluginRoots).toContain(join(home, ".well-known/promi"));
  });

  it("retains an operator's explicit profile override", () => {
    const home = fakeHome();
    const env = { PROMI_PROFILE_HOME: join(home, "explicit-profile") };
    const original = createAppPaths({ env });
    const supervised = createAppPaths({ env: { ...env, ...coreProfileEnvironment(original.root, false, env) } });
    expect(supervised).toEqual(original);
    expect(supervised.agentPluginRoots).not.toContain(join(home, ".well-known/promi"));
  });

  it("forces a probe into its own profile even when the parent selected that path", () => {
    const home = fakeHome();
    const profile = join(home, "probe-profile");
    const overrides = coreProfileEnvironment(profile, true, { PROMI_PROFILE_HOME: profile });
    expect(overrides).toEqual({ PROMI_PROFILE_HOME: profile, PROMI_SHARED_AGENTS_DIR: join(profile, "agents"), PROMI_MAIN_CHAT_GREETING: "0" });
    const paths = createAppPaths({ env: overrides });
    expect(paths.root).toBe(profile);
    expect(paths.sharedAgentsDir).toBe(join(profile, "agents"));
    expect(paths.agentPluginRoots).toEqual([profile, join(profile, "plugins/active")]);
  });

  it("honors a distinct host-selected profile instead of falling back to production", () => {
    const home = fakeHome();
    const profile = join(home, "separate-profile");
    const overrides = coreProfileEnvironment(profile, false, {});
    expect(overrides).toEqual({ PROMI_PROFILE_HOME: profile });
    expect(createAppPaths({ env: overrides }).root).toBe(profile);
  });
});
