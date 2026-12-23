import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("durable product configuration publication", () => {
  it.each(["selection", "activation"])("does not change memory, revision or listeners after a failed %s write", (phase) => {
    const root = mkdtempSync(join(tmpdir(), "promi-config-publication-"));
    roots.push(root);
    const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
    const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
    const before = config.snapshot();
    const stored = readFileSync(paths.configFile, "utf8");
    const publish = vi.fn();
    config.subscribe(publish);
    // A real filesystem failure, not a mocked writer that could miss publication order.
    renameSync(paths.configFile, `${paths.configFile}.before`);
    mkdirSync(paths.configFile);
    expect(() => phase === "selection"
      ? config.setPluginConfiguration("fixture", { apiKey: "{{fixture.next_key}}" })
      : config.setPluginOverride("fixture", true)).toThrow();
    expect(config.snapshot()).toEqual(before);
    expect(publish).not.toHaveBeenCalled();
    expect(readFileSync(`${paths.configFile}.before`, "utf8")).toBe(stored);
  });
});
