import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { createRegistry } from "@promi/runtime/native";
import { afterEach, describe, expect, it } from "vitest";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function plugin(root: string, id: string) {
  mkdirSync(join(root, "com.promi"), { recursive: true });
  writeFileSync(join(root, "com.promi/main.mjs"), `import {defineExtension} from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
export default () => defineExtension({name:'plugin.${id}'});`);
  writeFileSync(join(root, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: id, description: "Discovery isolation fixture",
    extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs" } } } }));
  return root;
}

/** A bundled plugin that keeps a retained local copy, a plain bundled plugin, a local copy and an ordinary discovered plugin. */
function fixture(lifecycleRecord: string) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "promi-plugin-discovery-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "discovery"), profile = join(root, "profile");
  plugin(join(discovery, "plain"), "plain");
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: profile, PROMI_PLUGIN_DIRS: [discovery, join(profile, "plugins", "active")].join(delimiter) } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  plugin(join(paths.managedPluginsDir, "active", "localone"), "localone");
  writeFileSync(join(paths.managedPluginsDir, "lifecycle.json"), lifecycleRecord);
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => config.close());
  const diagnostics: string[] = [];
  const manager = new NativePluginManager(paths, config, { registry: createRegistry(), secure: tool => tool, consent: () => true,
    withIdleRebind: publish => publish(), onDiagnostic: message => diagnostics.push(message),
    builtIns: [{ root: plugin(join(root, "bundled/keeper"), "keeper"), preserveManagedLocal: true }, { root: plugin(join(root, "bundled/simple"), "simple") }] });
  cleanup.push(() => manager.close());
  return { manager, diagnostics };
}
const status = (manager: NativePluginManager, id: string) => manager.snapshot().find(p => p.id === id);

describe("plugin discovery isolation", () => {
  it("starts with an unreadable local plugin record, withholding only plugins whose saved data it can't check", async () => {
    const { manager, diagnostics } = fixture("{ not json");
    expect(() => manager.discoverForApproval()).not.toThrow();
    await manager.reloadPlugins();
    for (const id of ["localone", "keeper"]) {
      expect(manager.isEnabled(id)).toBe(false);
      expect(status(manager, id)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/couldn't read its record of local plugins/u) });
    }
    expect(manager.isEnabled("simple"), manager.problem("simple")).toBe(true);
    expect(manager.isEnabled("plain"), manager.problem("plain")).toBe(true);
    expect(diagnostics.some(message => /record is unreadable/u.test(message))).toBe(true);
  }, 60_000);

  it("leaves a bundled plugin off, instead of switching copies, when its retained local copy is unreadable", async () => {
    const { manager } = fixture(JSON.stringify({ version: 3, plugins: {
      keeper: { enabled: true, current: { id: "0123456789abcdef", preparedAt: "2026-01-01T00:00:00.000Z", source: "/missing/keeper" } } } }));
    expect(() => manager.discoverForApproval()).not.toThrow();
    await manager.reloadPlugins();
    expect(manager.isEnabled("keeper")).toBe(false);
    expect(status(manager, "keeper")?.message).toMatch(/local copy of this plugin can't be read/u);
    for (const id of ["simple", "plain", "localone"]) expect(manager.isEnabled(id), manager.problem(id)).toBe(true);
  }, 60_000);
});
