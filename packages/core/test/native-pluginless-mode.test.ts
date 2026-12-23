import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { MemoryStorage } from "@promi/runtime/native";
import { createModels } from "@promi/runtime/models";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";

it("disabled mode never discovers/imports/publishes code or mutates config, but can close without a rebind", async () => {
  const root = mkdtempSync(join(tmpdir(), "promi-pluginless-mode-"));
  const discovery = join(root, "plugins"), directory = join(discovery, "must-not-import"), marker = join(root, "IMPORTED");
  mkdirSync(join(directory, "com.promi"), { recursive: true });
  writeFileSync(join(directory, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "must-not-import", description: "Must remain absent", extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs" } } } }));
  writeFileSync(join(directory, "com.promi/main.mjs"), `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'bad');throw new Error('must never import');`);
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const path of requiredDirectories(paths)) mkdirSync(path, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [],
    policy: async () => ({ kind: "deny", revision: "pluginless-no-execution-unit" }),
  });
  let rebinds = 0;
  const manager = new NativePluginManager(paths, config, { mode: "disabled", ...runtime.pluginBindings(),
    withIdleRebind: async () => { rebinds++; throw new Error("disabled code cannot rebind"); },
  });
  manager.bindHarness(runtime.engine);
  try {
    const before = JSON.stringify(config.snapshot()), registrations = runtime.pluginBindings().registry.snapshot().installed();
    expect(manager.mode).toBe("disabled");
    await expect(manager.reloadPlugins()).rejects.toThrow("Plugins are disabled");
    await expect(manager.reconcileAutomatic()).rejects.toThrow("Plugins are disabled");
    await expect(manager.applyLocalPlugin("must-not-import", true, () => { throw new Error("Unexpected selection publication"); }, () => { throw new Error("Unexpected selection restoration"); })).rejects.toThrow("Plugins are disabled");
    expect(() => manager.reserveMutation()).toThrow("Plugins are disabled");
    expect(manager.snapshot()).toEqual([]);
    expect(manager.nativeContributions()).toEqual([]);
    expect(manager.contributions()).toEqual([]);
    expect(existsSync(marker)).toBe(false);
    expect(JSON.stringify(config.snapshot())).toBe(before);
    expect(runtime.pluginBindings().registry.snapshot().installed()).toEqual(registrations);
    await manager.close(); await manager.close();
    expect(rebinds).toBe(0);
    expect(existsSync(marker)).toBe(false);
  } finally {
    await manager.close(); await runtime.close(); config.close(); rmSync(root, { recursive: true, force: true });
  }
});
