// UNRUN. Existing shared paths must also remain byte/mode-identical on refusal.
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAppPaths } from "@promi/config";
import { claimNativeProfile } from "../src/core/prompts/profile.js";

it.each(["legacy", "root-link", "parent-link"])("does not mutate existing shared directories on %s refusal", kind => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "promi-shared-untouched-")));
  try {
    const shared = join(root, "shared"), registry = join(root, "registry", "instances");
    for (const directory of [shared, registry]) {
      mkdirSync(directory, { recursive: true }); chmodSync(directory, 0o750);
      const sentinel = join(directory, "sentinel");
      writeFileSync(sentinel, "UNCHANGED_SHARED_BYTES", { mode: 0o600 });
      chmodSync(sentinel, 0o640); // Independent of the test shell’s umask.
    }
    const target = join(root, "target"); mkdirSync(target); chmodSync(target, 0o750);
    writeFileSync(join(target, "config.json"), "UNCHANGED_LEGACY_BYTES", { mode: 0o600 });
    const link = join(root, "link");
    if (kind !== "legacy") symlinkSync(target, link);
    const profile = kind === "legacy" ? target : kind === "root-link" ? link : join(link, "new-profile");
    const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: profile, PROMI_SHARED_AGENTS_DIR: shared, PROMI_RUNTIME_REGISTRY_DIR: registry } });
    const modes = [shared, registry, target].map(path => lstatSync(path).mode);
    expect(() => claimNativeProfile(paths)).toThrow();
    expect([shared, registry, target].map(path => lstatSync(path).mode)).toEqual(modes);
    expect(readdirSync(target)).toEqual(["config.json"]);
    expect(readFileSync(join(target, "config.json"), "utf8")).toBe("UNCHANGED_LEGACY_BYTES");
    for (const directory of [shared, registry]) {
      expect(readdirSync(directory)).toEqual(["sentinel"]);
      expect(readFileSync(join(directory, "sentinel"), "utf8")).toBe("UNCHANGED_SHARED_BYTES");
      expect(lstatSync(join(directory, "sentinel")).mode & 0o777).toBe(0o640);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
