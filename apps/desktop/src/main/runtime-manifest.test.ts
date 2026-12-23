import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// The launcher module is intentionally plain ESM so Node can execute it before any build.
// @ts-expect-error It has no declaration file; this test exercises its runtime contract.
import * as runtimeManifest from "../../scripts/runtime-manifest.mjs";

const {
  PROMI_RUNTIME_MANIFEST_ENV,
  registerRuntimeInstance,
  runtimeInstanceId,
  runtimeRegistryDirectory,
} = runtimeManifest;

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "promi-runtime-manifest-"));
  return {
    root,
    repo: join(root, "repo"),
    registry: join(root, "profile", "runtime", "instances"),
  };
}

describe("Promi runtime manifests", () => {
  it("allows multiple profiles to publish into one shared registry", () => {
    expect(runtimeRegistryDirectory({
      PROMI_PROFILE_DIRNAME: ".promi-dev",
      PROMI_RUNTIME_REGISTRY_DIR: "/tmp/shared-promi-runtimes",
    })).toBe("/tmp/shared-promi-runtimes");
  });

  it("derives identity only from canonical repo, mode, and surface", () => {
    const { repo } = scratch();
    mkdirSync(repo);
    const identity = { repositoryRoot: repo, mode: "development", surface: "web" };

    expect(runtimeInstanceId({ ...identity, exposure: "local", port: 55_556 })).toBe(
      runtimeInstanceId({ ...identity, exposure: "tailscale", port: 56_667 }),
    );
    expect(runtimeInstanceId(identity)).not.toBe(
      runtimeInstanceId({ ...identity, mode: "production" }),
    );
  });

  it("publishes the manifest path and retains latest stopped state", () => {
    const { repo, registry } = scratch();
    mkdirSync(repo);
    const env: Record<string, string> = {
      HERDR_ENV: "1",
      HERDR_WORKSPACE_ID: "workspace-1",
      HERDR_TAB_ID: "tab-1",
      HERDR_PANE_ID: "pane-1",
    };
    const times = [
      new Date("2026-08-27T01:00:00Z"),
      new Date("2026-08-27T01:00:01Z"),
      new Date("2026-08-27T02:00:00Z"),
      new Date("2026-08-27T02:00:01Z"),
    ];
    const registration = registerRuntimeInstance({
      repositoryRoot: repo,
      mode: "production",
      surface: "web",
      exposure: "tailscale",
      launchCommand: "pnpm start:tailscale",
      registryDirectory: registry,
      env,
      pid: 4242,
      ownerToken: "launch-1",
      now: () => times.shift(),
      isProcessAlive: () => false,
    });

    expect(env[PROMI_RUNTIME_MANIFEST_ENV]).toBe(registration.manifestPath);
    registration.markRunning({ origin: "https://promi.example:1337", port: 1337 });
    registration.markStopped({ exitCode: 0 });
    const manifest = JSON.parse(readFileSync(registration.manifestPath, "utf8"));
    expect(manifest).toMatchObject({
      instanceId: registration.instanceId,
      state: "stopped",
      exposure: "tailscale",
      origin: "https://promi.example:1337",
      port: 1337,
      stoppedAt: "2026-08-27T02:00:00.000Z",
      exitCode: 0,
      processManager: {
        kind: "herdr",
        workspaceId: "workspace-1",
        tabId: "tab-1",
        paneId: "pane-1",
      },
    });
  });

  it("distinguishes the stable owner from application generations and empty startup", () => {
    const { repo, registry } = scratch();
    mkdirSync(repo);
    const registration = registerRuntimeInstance({
      repositoryRoot: repo, mode: "production", surface: "web", exposure: "local",
      launchCommand: "pnpm start", registryDirectory: registry, env: {},
      pid: 4242, isProcessAlive: () => false,
    });
    registration.markApplication({ supervisorPid: 4242, applicationPid: null, generation: null, phase: "building" });
    expect(registration.manifest().process.pid).toBe(4242);
    expect(registration.manifest().lifecycle).toEqual({ supervisorPid: 4242, applicationPid: null, generation: null, phase: "building" });
    registration.markApplication({ supervisorPid: 4242, applicationPid: 4243, generation: "generation-a", phase: "succeeded" });
    expect(() => registration.markApplication({ supervisorPid: 9999, applicationPid: 4243, generation: "generation-a", phase: "succeeded" })).toThrow("Invalid application");
    registration.markStopped({ exitCode: 0 });
    expect(registration.manifest().lifecycle).toEqual({ supervisorPid: 4242, applicationPid: null, generation: "generation-a", phase: "stopped" });
  });

  it("rejects a second live process for the same deterministic slot", () => {
    const { repo, registry } = scratch();
    mkdirSync(repo);
    const options = {
      repositoryRoot: repo,
      mode: "development",
      surface: "web",
      exposure: "local",
      launchCommand: "pnpm dev",
      registryDirectory: registry,
      env: {},
      pid: 4242,
      ownerToken: "first",
      isProcessAlive: () => true,
    };
    registerRuntimeInstance(options);

    expect(() => registerRuntimeInstance({
      ...options,
      pid: 4243,
      ownerToken: "second",
    })).toThrow("development web is already running");
  });
});
