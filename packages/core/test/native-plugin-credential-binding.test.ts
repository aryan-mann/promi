// Real manifest discovery/import/NativePluginManager credential binding; no Vault,
// private selection callback, network, account, or secret is needed for this regression.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { createModels } from "@promi/runtime/testing";
import { MemoryStorage } from "@promi/runtime/native";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
it("binds a plugin's secret-ref setting to its own source and declared endpoint", async () => {
  const root = mkdtempSync(join(tmpdir(), "native-plugin-credential-binding-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "empty-discovery"); mkdirSync(discovery);
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "manifest-binding-test" }),
  }); cleanup.push(() => runtime.close());
  const approved: string[] = [];
  const manager = new NativePluginManager(paths, config, {
    ...runtime.pluginBindings(),
    builtIns: [{ root: fileURLToPath(new URL("./fixtures/credential-plugin/", import.meta.url)), source: "Optional" as const }],
    withIdleRebind: async publish => { await publish(); },
    consent: source => { approved.push(source.plugin); return true; },
  });
  manager.bindHarness(runtime.engine); runtime.install(manager.authorityExtension());
  cleanup.push(() => manager.close());
  await manager.reloadPlugins();
  for (const [id, endpoint] of [["credential-fixture", "https://r.jina.ai/"]] as const) {
    expect(manager.isEnabled(id)).toBe(false);
    await manager.setPreference(id, "enabled"); await manager.whenApplied();
    expect(manager.problem(id)).toBeUndefined(); expect(manager.isEnabled(id)).toBe(true);
    // Built-ins ship with Promi: turning one on doesn't consult the code consent.
    expect(approved).not.toContain(id);
    expect(manager.credentialFields(id)).toEqual(["apiKey"]);
    const source = manager.source(id); if (!source) throw new Error("Actual native source missing");
    const binding = manager.credentialBinding(id, "apiKey");
    expect(binding).toMatchObject({ endpoint, reference: "", plugin: id, field: "apiKey", source: source.identity, revision: source.revision });
    expect(binding.slot).toBe(manager.credentialSlot(id, "apiKey"));
    expect(binding.consumer.startsWith(binding.slot)).toBe(true);
    expect(manager.credentialBindingForSource(source.identity, "apiKey")).toEqual(binding);
    expect(() => manager.credentialBinding(id, "not-a-credential")).toThrow();
    expect(() => manager.validateConfigurationUpdate(id, { endpoint: "https://attacker.invalid/key" })).toThrow(/Unknown setting/);
    expect(() => manager.validateConfigurationUpdate(id, { apiKey: "raw-secret-not-a-reference" })).toThrow();
    // What the plugin needs the key for: the endpoint's host plus its declared extras.
    expect(binding.hosts).toEqual(["r.jina.ai", "api.jina.ai"]);
    await manager.setPreference(id, "disabled"); await manager.whenApplied();
    expect(() => manager.credentialBinding(id, "apiKey")).toThrow();
  }
});
