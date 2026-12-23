// UNRUN. Native registry/resource/lifecycle tests, not app integration. Built-app workflow:
// native-todo-workflow.e2e.mjs. No legacy package aliases or invented package skill catalogue.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { context, MemoryStorage } from "@promi/runtime/native";
import { createModels } from "@promi/runtime/testing";
import { afterEach, describe, expect, it } from "vitest";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { PluginLifecycle } from "../src/core/system/plugins/lifecycle.js";
import { ProductConfigStore } from "../src/core/config/store.js";
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
async function fixture(broken = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-bundled-"))); cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const bundle = join(root, "bundle"); cpSync(resolve(import.meta.dirname, "../../built-in-plugins/todo-board"), bundle, { recursive: true });
  if (broken) writeFileSync(join(bundle, "com.promi/tools/main.mjs"), 'throw new Error("Intentional import failure");');
  mkdirSync(join(root, "node_modules/@promi"), { recursive: true });
  symlinkSync(resolve(dirname(fileURLToPath(import.meta.resolve("@promi/runtime/plugins"))), ".."), join(root, "node_modules/@promi/runtime"));
  symlinkSync(resolve(import.meta.dirname, "../node_modules/typebox"), join(root, "node_modules/typebox"));
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanups.push(() => config.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "no-execution-in-resource-test" }) });
  cleanups.push(() => runtime.close());
  let approved = true;
  const plugins = new NativePluginManager(paths, config, { ...runtime.pluginBindings(), builtIns: [{ root: bundle, preserveManagedLocal: true }], consent: () => approved,
    // No native task is ever admitted in these isolated resource tests.
    withIdleRebind: async publish => { if ((await runtime.engine.inspect(context.BACKGROUND_CONTEXT)).tasks.length) throw new Error("Not a live reload fixture"); await publish(); },
  });
  cleanups.push(() => plugins.close());
  await plugins.reloadPlugins();
  const lifecycle = new PluginLifecycle(paths, { owner: id => plugins.origin(id), apply: (id, enabled, publishSelection, restoreSelection) => plugins.applyLocalPlugin(id, enabled, publishSelection, restoreSelection), problem: id => plugins.problem(id) });
  return { root, paths, bundle, config, plugins, lifecycle, deny() { approved = false; } };
}
function localSource(root: string, dataVersion = 5) {
  const source = join(root, "local"); mkdirSync(join(source, "com.promi/ui"), { recursive: true });
  writeFileSync(join(source, "com.promi/ui/board.html"), "<!doctype html><title>Retained native resource</title>");
  writeFileSync(join(source, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "todo-board", version: "0.7.0", extensions: { "com.promi": {
    defaultEnabled: true, dataVersion, contributions: [{ kind: "threadPanel", id: "panel", title: "Retained board", file: "retained.page", entry: "./com.promi/ui/board.html", permissions: { capabilities: [], reason: "Display retained resources." } }],
  } } })); return source;
}
describe("distribution-owned native plugin resources (UNRUN)", () => {
  it("publishes only approved enabled native tools/pages, without package materialization or SQLite allocation", async () => {
    const f = await fixture();
    expect(f.plugins.snapshot().find(p => p.id === "todo-board")).toMatchObject({ source: "Optional", enabled: false });
    expect(f.plugins.source("todo-board")).toBeUndefined();
    expect(() => f.plugins.contributionEntry("todo-board", "panel")).toThrow();
    await f.plugins.setPreference("todo-board", "enabled"); await f.plugins.whenApplied();
    expect(f.plugins.isEnabled("todo-board"), f.plugins.problem("todo-board")).toBe(true);
    expect(f.plugins.source("todo-board")).toMatchObject({ plugin: "todo-board", root: f.bundle, identity: expect.stringMatching(/^native:/u) });
    expect(f.plugins.nativeContributions()[0]?.tools?.some(t => t.name === "todo_board")).toBe(true);
    // Agent Plugin resource conventions discover this shipped skill without a legacy package.
    expect(f.plugins.agentPluginSkillPaths()).toEqual([join(f.bundle, "skills/kanban-todo")]);
    expect(f.plugins.pagePermission("todo-board", "panel").permissions.capabilities).toEqual(["scripts", "tools.call"]);
    expect(f.plugins.contributionEntry("todo-board", "panel").html).toContain("window.chats.open");
    expect(existsSync(join(f.paths.stateDir, "todo.sqlite"))).toBe(false);
    await f.plugins.setPreference("todo-board", "disabled"); await f.plugins.whenApplied();
    expect(f.plugins.nativeContributions()).toEqual([]); expect(f.plugins.contributions()).toEqual([]);
  });
  it("loads built-in code without a separate approval once turned on, and nothing while off", async () => {
    const f = await fixture(); f.deny(); await f.plugins.reloadPlugins();
    expect(f.plugins.isEnabled("todo-board")).toBe(false);
    expect(f.plugins.nativeContributions()).toEqual([]); expect(f.plugins.contributions()).toEqual([]);
    expect(existsSync(join(f.paths.stateDir, "todo.sqlite"))).toBe(false);
    // Built-ins ship with Promi itself, so the code consent (denying here) isn't consulted.
    await f.plugins.setPreference("todo-board", "enabled"); await f.plugins.whenApplied();
    expect(f.plugins.isEnabled("todo-board"), f.plugins.problem("todo-board")).toBe(true);
  });
  it("retains a managed owner and saved off preference until explicit Remove, without deleting rollback copies", async () => {
    const f = await fixture();
    const old = new PluginLifecycle(f.paths, { owner: () => undefined, apply: async (_id, _enabled, publishSelection) => { publishSelection(); }, problem: () => undefined });
    old.prepare(localSource(f.root)); await old.activate("todo-board"); f.config.setPluginOverride("todo-board", false);
    const saved = readFileSync(f.paths.configFile, "utf8"); await f.plugins.reloadPlugins();
    expect(readFileSync(f.paths.configFile, "utf8")).toBe(saved);
    expect(f.plugins.snapshot()[0]).toMatchObject({ source: "Built by you", enabled: false });
    await f.plugins.setPreference("todo-board", "enabled"); await f.plugins.whenApplied();
    expect(f.plugins.contributionEntry("todo-board", "panel").html).toContain("Retained native resource");
    const copies = old.inspect()[0]; await f.lifecycle.remove("todo-board");
    expect(old.inspect()[0]).toMatchObject({ ...copies, enabled: false });
    await f.plugins.setPreference("todo-board", "enabled"); await f.plugins.whenApplied();
    expect(f.plugins.contributionEntry("todo-board", "panel").html).not.toContain("Retained native resource");
    expect(old.inspect()[0]?.current).toEqual(copies?.current);
  });
  it("fences a newer retained data version before native import", async () => {
    const f = await fixture(); const old = new PluginLifecycle(f.paths, { owner: () => undefined, apply: async (_id, _enabled, publishSelection) => { publishSelection(); }, problem: () => undefined });
    old.prepare(localSource(f.root, 6)); await old.activate("todo-board"); await old.remove("todo-board"); await f.plugins.reloadPlugins();
    await expect(f.plugins.setPreference("todo-board", "enabled")).rejects.toThrow(/newer/u);
    expect(f.plugins.isEnabled("todo-board")).toBe(false); expect(f.plugins.nativeContributions()).toEqual([]);
  });
  it("records import risk after approval even when native import fails; preserves copies and explicit data-risk recovery", async () => {
    const f = await fixture(true); const old = new PluginLifecycle(f.paths, { owner: () => undefined, apply: async (_id, _enabled, publishSelection) => { publishSelection(); }, problem: () => undefined });
    old.prepare(localSource(f.root, 4)); await old.activate("todo-board"); await old.remove("todo-board"); const before = old.inspect()[0];
    await f.plugins.reloadPlugins(); await f.plugins.setPreference("todo-board", "enabled"); await f.plugins.whenApplied();
    expect(f.plugins.snapshot()[0]).toMatchObject({ status: "unavailable", enabled: false });
    // Node import may have effects before throwing. Native host correctly records the data
    // risk BEFORE import, unlike the retired package-materializer's missing-file check.
    expect(old.inspect()[0]).toMatchObject({ enabled: false, current: before?.current, data: { version: 5, copy: "built-in" } });
    expect(old.dataRisk("todo-board", "current")).toMatch(/data version 5/u);
    await expect(old.restore("todo-board")).rejects.toThrow(/data risk/u);
    expect(f.plugins.contributions()).toEqual([]); expect(existsSync(join(f.paths.stateDir, "todo.sqlite"))).toBe(false);
  });
});
