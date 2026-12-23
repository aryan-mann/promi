import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  compareVersions,
  fetchInstaller,
  latestReleaseTag,
  readInstallIdentity,
  versionLine,
} from "../../scripts/upgrade.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function bundle(release: Record<string, unknown> | undefined) {
  const root = mkdtempSync(join(tmpdir(), "promi-upgrade-test-"));
  roots.push(root);
  const current = join(root, "current");
  mkdirSync(current);
  if (release) writeFileSync(join(current, "RELEASE.json"), JSON.stringify(release));
  writeFileSync(join(current, "package.json"), JSON.stringify({ version: "9.9.9" }));
  return { root, current };
}

describe("promi version and upgrade helpers", () => {
  it("describes an installed release and finds its install root", () => {
    const { root, current } = bundle({
      version: "1.0.1",
      sourceCommit: "dce7aeefb5daecdacfeb466a898b174f5ae6848d",
      platform: "linux",
      architecture: "x64",
    });
    const identity = readInstallIdentity(current);
    expect(identity).toMatchObject({ kind: "release", version: "1.0.1", installRoot: root });
    expect(versionLine(identity)).toBe("Promi 1.0.1 (dce7aee, linux-x64)");
  });

  it("treats a folder without RELEASE.json as a source checkout", () => {
    const { current } = bundle(undefined);
    const identity = readInstallIdentity(current);
    expect(identity).toMatchObject({ kind: "source", version: "9.9.9", installRoot: undefined });
    expect(versionLine(identity)).toMatch(/^Promi 9\.9\.9 \(.*source checkout\)$/);
  });

  it("compares versions numerically", () => {
    expect(compareVersions("1.0.1", "v1.0.1")).toBe(0);
    expect(compareVersions("1.2.1", "v1.10.0")).toBe(-1);
    expect(compareVersions("2.0.0", "v1.9.9")).toBe(1);
  });

  it("reads the latest upstream tag with the user's gh transport and rejects anything else", () => {
    const run = vi.fn(() => "v1.0.1\n");
    expect(latestReleaseTag(run)).toBe("v1.0.1");
    expect(run).toHaveBeenCalledWith(["api", "repos/aryan-mann/promi/releases/latest", "--jq", ".tag_name"]);
    expect(() => latestReleaseTag(() => "Not Found")).toThrow(/latest Promi release/);
  });

  it("fetches the installer from the same upstream repository without a plugin recommendation", () => {
    vi.stubEnv("PROMI_UPGRADE_INSTALLER", "");
    const run = vi.fn(() => "#!/bin/sh\n");
    expect(fetchInstaller(run)).toBe("#!/bin/sh\n");
    expect(run).toHaveBeenCalledWith([
      "api", "-H", "Accept: application/vnd.github.raw", "repos/aryan-mann/promi/contents/scripts/install.sh",
    ]);
  });

  it("keeps the explicit local installer override for offline testing", () => {
    const { current } = bundle(undefined);
    const installer = join(current, "install.sh");
    writeFileSync(installer, "#!/bin/sh\n# local installer\n");
    vi.stubEnv("PROMI_UPGRADE_INSTALLER", installer);
    const run = vi.fn(() => { throw new Error("No network expected"); });
    expect(fetchInstaller(run)).toBe("#!/bin/sh\n# local installer\n");
    expect(run).not.toHaveBeenCalled();
  });
});
