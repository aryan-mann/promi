import { describe, expect, it } from "vitest";

// The launcher helper is plain ESM so Node can run it before any application build.
// @ts-expect-error It has no declaration file; this test exercises its runtime contract.
import { configureDevelopmentProfile } from "../../scripts/development-profile.mjs";

describe("development profile configuration", () => {
  it("isolates the default development profile and shared agents data", () => {
    const env: Record<string, string> = {};

    const configured = configureDevelopmentProfile(env, { home: "/tmp/promi-home" });

    expect(env).toMatchObject({
      PROMI_PROFILE_DIRNAME: ".promi-dev",
      PROMI_SHARED_AGENTS_DIR: "/tmp/promi-home/.agents-dev",
      PROMI_RUNTIME_REGISTRY_DIR: "/tmp/promi-home/.promi/runtime/instances",
    });
    expect(configured).toEqual({
      profileRoot: "/tmp/promi-home/.promi-dev",
      sharedAgentsDirectory: "/tmp/promi-home/.agents-dev",
      runtimeRegistryDirectory: "/tmp/promi-home/.promi/runtime/instances",
    });
  });

  it("refuses an explicit production profile", () => {
    expect(() => configureDevelopmentProfile(
      { PROMI_PROFILE_HOME: "/tmp/promi-home/.promi" },
      { home: "/tmp/promi-home" },
    )).toThrow(/Development launch refused the production Promi profile/);

    expect(() => configureDevelopmentProfile(
      { PROMI_PROFILE_DIRNAME: ".promi" },
      { home: "/tmp/promi-home" },
    )).toThrow(/Development launch refused the production Promi profile/);
  });

  it("preserves an explicit scratch profile as a self-contained launch", () => {
    const env: Record<string, string> = {
      PROMI_PROFILE_HOME: "/tmp/promi-scratch",
    };

    const configured = configureDevelopmentProfile(env, { home: "/tmp/promi-home" });

    expect(env.PROMI_PROFILE_DIRNAME).toBeUndefined();
    expect(env.PROMI_SHARED_AGENTS_DIR).toBeUndefined();
    expect(env.PROMI_RUNTIME_REGISTRY_DIR).toBeUndefined();
    expect(configured).toEqual({
      profileRoot: "/tmp/promi-scratch",
      sharedAgentsDirectory: "/tmp/promi-scratch/.agents",
      runtimeRegistryDirectory: "/tmp/promi-scratch/runtime/instances",
    });
  });
});
