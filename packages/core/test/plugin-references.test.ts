import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { createAppPaths, requiredDirectories } from "@promi/config";
import { pluginContributionsSchema, pluginReferencesSchema } from "@promi/protocol";
import { createRegistry } from "@promi/runtime/native";
import { expect, it } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import fixture from "./fixtures/reference-panel/plugin.json";

it("publishes only explicitly enabled, uniquely owned schemes without granting page access", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "promi-references-")));
  const discovery = join(root, "plugins");
  const source = join(import.meta.dirname, "fixtures/reference-panel");
  cpSync(source, join(discovery, fixture.name), { recursive: true });
  const other = "other-directory";
  cpSync(source, join(discovery, other), { recursive: true });
  writeFileSync(join(discovery, other, "plugin.json"), JSON.stringify({
    ...fixture, name: other, extensions: { "com.promi": { ...fixture.extensions["com.promi"], defaultEnabled: true } },
  }));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const manager = new NativePluginManager(paths, config, {
    registry: createRegistry(), secure: () => { throw new Error("Unexpected executable contribution"); },
    withIdleRebind: publish => publish(),
  });
  const references = () => pluginContributionsSchema.parse({ contributions: manager.contributions() })
    .contributions.flatMap(page => page.kind === "threadPanel" && page.references ? [page.references] : []);
  try {
    await manager.reloadPlugins();
    expect(manager.isEnabled(other)).toBe(true);
    expect(references()).toEqual([]);
    await manager.setPreference(fixture.name, "enabled");
    await manager.whenApplied();
    expect(references()).toEqual([{ scheme: "person", items: [
      { id: "will", label: "Person Name", description: "Design review contact" },
    ] }]);
    expect(manager.pagePermission(fixture.name, "directory").permissions.capabilities).toEqual([]);
    await manager.setPreference(other, "enabled");
    await manager.whenApplied();
    expect(manager.contributions()).toHaveLength(2);
    expect(references()).toEqual([]);
    await manager.setPreference(other, "disabled");
    await manager.whenApplied();
    expect(references()).toHaveLength(1);
    await manager.setPreference(fixture.name, "disabled");
    await manager.whenApplied();
    expect(references()).toEqual([]);
    expect(() => manager.pagePermission(fixture.name, "directory")).toThrow();
  } finally {
    await manager.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects reserved schemes, alternate URL spellings, ambiguous and executable metadata", () => {
  const item = { id: "abc", label: "Example" };
  for (const scheme of ["https", "file", "promi", "javascript", "vbscript", "data", "Person", "a:b", "blob", "mailto"]) {
    expect(pluginReferencesSchema.safeParse({ scheme, items: [item] }).success).toBe(false);
  }
  for (const items of [[item, item], [{ ...item, id: "abc%2fetc" }], [{ ...item, id: "x)y" }],
    [{ ...item, label: "one\ntwo" }], [{ ...item, tool: "send" }], [{ ...item, label: "a\u202eb" }]]) {
    expect(pluginReferencesSchema.safeParse({ scheme: "issue", items }).success).toBe(false);
  }
});
