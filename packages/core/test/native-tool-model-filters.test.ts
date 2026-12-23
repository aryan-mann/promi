// Real manifest discovery/import of the built-in web search plugin through NativePluginManager:
// the plugin's own registerToolModelFilters call decides url_context, not a core name check.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { createModels } from "@promi/runtime/testing";
import { MemoryStorage } from "@promi/runtime/native";
import { builtinProviders } from "@promi/runtime/models";
import { registerToolModelFilters, withToolModelFilterRegistration, type NativePluginHost } from "@promi/runtime/plugins";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { modelAvailableTools } from "../src/core/system/plugins/tool-model-filters.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

it("uses the web search plugin's own model filter for url_context", async () => {
  const root = mkdtempSync(join(tmpdir(), "native-tool-model-filters-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "empty-discovery"); mkdirSync(discovery);
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "tool-model-filter-test" }),
  }); cleanup.push(() => runtime.close());
  const manager = new NativePluginManager(paths, config, {
    ...runtime.pluginBindings(),
    builtIns: [{ root: fileURLToPath(new URL("../../built-in-plugins/pi-web-search", import.meta.url)), source: "Optional" as const }],
    withIdleRebind: async publish => { await publish(); },
    consent: () => true,
  });
  manager.bindHarness(runtime.engine); runtime.install(manager.authorityExtension());
  cleanup.push(() => manager.close());
  await manager.reloadPlugins();
  expect(manager.toolModelFilters().size).toBe(0);
  if (!manager.isEnabled("pi-web-search")) { await manager.setPreference("pi-web-search", "enabled"); await manager.whenApplied(); }
  expect(manager.problem("pi-web-search")).toBeUndefined();
  const filters = manager.toolModelFilters();
  expect([...filters.keys()]).toEqual(["url_context"]);

  const providers = builtinProviders();
  const google = providers.find(p => p.id === "google")?.getModels().find(m => m.api === "google-generative-ai");
  const openai = providers.find(p => p.id === "openai")?.getModels().find(m => m.api === "openai-responses");
  if (!google || !openai) throw new Error("builtin models missing");
  const tools = [{ name: "web_search" }, { name: "url_context" }, { name: "read_url" }];
  expect(modelAvailableTools(tools, google, filters).map(t => t.name)).toEqual(["web_search", "url_context", "read_url"]);
  expect(modelAvailableTools(tools, openai, filters).map(t => t.name)).toEqual(["web_search", "read_url"]);
  expect(modelAvailableTools(tools, undefined, filters).map(t => t.name)).toEqual(["web_search", "read_url"]);

  await manager.setPreference("pi-web-search", "disabled"); await manager.whenApplied();
  expect(manager.toolModelFilters().size).toBe(0);
});

it("lets a plugin register model filters only once, inside its own factory", async () => {
  const host = { settings: () => ({}), onDispose: () => {} } as unknown as NativePluginHost;
  expect(() => registerToolModelFilters(host, { a: () => true })).toThrow(/plugin factory/);
  await withToolModelFilterRegistration(host, () => {
    expect(() => registerToolModelFilters(host, {})).toThrow(/Invalid/);
    expect(() => registerToolModelFilters(host, { "bad name": () => true })).toThrow(/Invalid/);
    registerToolModelFilters(host, { a: () => true });
    expect(() => registerToolModelFilters(host, { b: () => true })).toThrow(/once/);
  });
  await expect(withToolModelFilterRegistration(host, () => undefined)).rejects.toThrow(/already/);
});
