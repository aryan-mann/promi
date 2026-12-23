// UNRUN. Pure product/resource units; these do not claim app-host or native tool execution coverage.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { createRegistry } from "@promi/runtime/native";
import { afterEach, expect, it } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { nativeCode, sourceDigest } from "../src/core/system/plugins/source.js";
import { readAgentPlugin } from "../src/core/system/plugins/manifest.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function scratch() { const root = realpathSync(mkdtempSync(join(tmpdir(), "promi-native-resources-"))); roots.push(root); return root; }
function write(root: string, block: object) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "board", description: "Resource fixture", extensions: { "com.promi": block } }));
}
it("keeps pure pages/skills/styles/settings useful, gates them on enabled state and fences resource A→B→A grants", async () => {
  const root = scratch(), discovery = join(root, "roots"), plugin = join(discovery, "board");
  mkdirSync(join(plugin, "com.promi"), { recursive: true }); mkdirSync(join(plugin, "skills/board"), { recursive: true });
  writeFileSync(join(plugin, "com.promi/page.html"), "<!doctype html><h1>Board</h1>");
  writeFileSync(join(plugin, "com.promi/theme.css"), ":root { --example-color: red; }");
  writeFileSync(join(plugin, "skills/board/SKILL.md"), "---\nname: board\ndescription: Use the board\n---\nRead its page.");
  write(plugin, { defaultEnabled: true, stylesheet: "./com.promi/theme.css", configuration: { schema: { type: "object", properties: { show: { type: "boolean", title: "Show board", description: "Offer board", default: true } }, required: [], additionalProperties: false } }, contributions: [{ kind: "sidebarEntry", id: "board", title: "Board", entry: "./com.promi/page.html", file: "board.json", enabledBy: "show", permissions: { capabilities: [], reason: "Display the synthetic read-only board." } }] });
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } }); for (const d of requiredDirectories(paths)) mkdirSync(d, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const manager = new NativePluginManager(paths, config, { registry: createRegistry(), secure: () => { throw new Error("Resource-only fixtures must not register code"); }, withIdleRebind: publish => publish() });
  try {
    await manager.reloadPlugins(); expect(manager.isEnabled("board")).toBe(true);
    expect(manager.nativeContributions()).toEqual([]); // No code import/consent for resources.
    expect(manager.agentPluginSkillPaths()).toHaveLength(1);
    expect(manager.contributions()).toHaveLength(1); expect(manager.stylesheets()).toHaveLength(1);
    expect(manager.panelFile("board", "board")).toEqual({ file: "board.json", mainChatOnly: true });
    const first = manager.pagePermission("board", "board");
    await manager.setPreference("board", "disabled"); await manager.whenApplied();
    expect(manager.agentPluginSkillPaths()).toEqual([]); expect(manager.contributions()).toEqual([]); expect(manager.stylesheets()).toEqual([]);
    expect(() => manager.contributionEntry("board", "board")).toThrow(); expect(() => manager.stylesheetEntry("board")).toThrow();
    await manager.setPreference("board", "enabled"); await manager.whenApplied(); const third = manager.pagePermission("board", "board");
    expect(third.source).toBe(first.source); expect(third.fingerprint).not.toBe(first.fingerprint);
    await manager.update("board", { configuration: { show: false } }); await manager.whenApplied(); expect(manager.contributions()).toEqual([]);
    expect(existsSync(join(plugin, "board.json"))).toBe(false); // Discovery never initializes data.
  } finally { await manager.close(); }
});

it("uses ONLY the lifecycle record for preserveManagedLocal and refuses newer data without changing copies/data", async () => {
  const root = scratch(); const base = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  const active = join(base.managedPluginsDir, "active"), paths = { ...base, agentPluginRoots: [active] };
  for (const d of requiredDirectories(paths)) mkdirSync(d, { recursive: true });
  const bundle = join(root, "bundle"), copy = "aaaaaaaaaaaaaaaa", retained = join(paths.managedPluginsDir, "board/.copies", copy);
  write(bundle, { defaultEnabled: true, dataVersion: 2 }); mkdirSync(retained, { recursive: true }); cpSync(bundle, retained, { recursive: true }); write(retained, { defaultEnabled: true, dataVersion: 1 });
  const recordPath = join(paths.managedPluginsDir, "lifecycle.json");
  const record = { version: 3, plugins: { board: { enabled: true, current: { id: copy, source: join(root, "author"), preparedAt: "2026-01-01T00:00:00.000Z", dataVersion: 1 }, data: { version: 1, copy } } } };
  writeFileSync(recordPath, JSON.stringify(record));
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const manager = new NativePluginManager(paths, config, { registry: createRegistry(), secure: () => { throw new Error("Resource-only fixtures must not register code"); }, withIdleRebind: publish => publish(), builtIns: [{ root: bundle, preserveManagedLocal: true }] });
  try {
    await manager.reloadPlugins(); expect(manager.origin("board")).toEqual({ root: retained });
    expect(manager.isEnabled("board")).toBe(true);
    record.plugins.board.data.version = 3; writeFileSync(recordPath, JSON.stringify(record));
    await manager.reloadPlugins(); expect(manager.isEnabled("board")).toBe(false); expect(manager.problem("board")).toContain("newer");
    // Never fall through from incompatible retained local to a bundled owner.
    expect(manager.origin("board")).toEqual({ root: retained });
    record.plugins.board.enabled = false; writeFileSync(recordPath, JSON.stringify(record));
    await manager.reloadPlugins(); expect(manager.isEnabled("board")).toBe(false); expect(manager.problem("board")).toContain("newer");
    expect(readFileSync(recordPath, "utf8")).toBe(JSON.stringify(record));
    expect(existsSync(retained)).toBe(true); expect(existsSync(join(retained, "board.json"))).toBe(false);
  } finally { await manager.close(); }
});

it("does not turn invalid legacy package fields into enabled-working resource plugins", () => {
  const root = scratch(); write(root, { defaultEnabled: true, package: "./outside" });
  const plugin = readAgentPlugin(root, "Synthetic", () => {}); expect(plugin).toBeDefined();
  expect(nativeCode(plugin!).problem).toContain("Unsupported legacy1.4-code");
  const before = sourceDigest(root); writeFileSync(join(root, "helper.mjs"), "export const changed = true;"); expect(sourceDigest(root)).not.toBe(before);
});
