// Manager boundary, using the real Pi registry and source leases; no app or model calls.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { MemoryStorage } from "@promi/runtime/native";
import { createModels } from "@promi/runtime/testing";
import { ProductConfigStore } from "../src/core/config/store.js";
import { createNativeApplicationCodeConsent, PluginCodeApprovals, settingsPluginActivation } from "../src/core/system/plugins/code-consent.js";
import { sourceDigest } from "../src/core/system/plugins/source.js";
import { AWAITING_CODE_APPROVAL, NativePluginManager } from "../src/core/system/plugins/manager.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "promi-activation-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "plugins");
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => config.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [],
    policy: async () => ({ kind: "deny", revision: "plugin-activation-test" }) });
  cleanup.push(() => runtime.close());
  const lifetime = new AbortController(), approvals = new PluginCodeApprovals(join(root, "approvals.json"));
  cleanup.push(() => lifetime.abort());
  const { registry, secure } = runtime.pluginBindings();
  const manager = new NativePluginManager(paths, config, { registry, secure, withIdleRebind: publish => publish(),
    consent: createNativeApplicationCodeConsent({ approvals, ready: () => true, signal: lifetime.signal }) });
  let closing: Promise<void> | undefined;
  const close = () => closing ??= manager.whenSettled().then(() => manager.close());
  cleanup.push(close);
  function manifest(name: string, block: object) {
    const dir = join(discovery, name);
    mkdirSync(join(dir, "com.promi"), { recursive: true });
    writeFileSync(join(dir, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name, description: "Activation fixture", extensions: { "com.promi": block } }));
    return dir;
  }
  return { manager, manifest, registry, approvals, close };
}

it("does not advertise saved resources before publication or revive the old source across a queued off/on", async () => {
  const { manager, manifest, close } = await fixture();
  const dir = manifest("guide", { defaultEnabled: false });
  mkdirSync(join(dir, "skills/guide"), { recursive: true });
  writeFileSync(join(dir, "skills/guide/SKILL.md"), "---\nname: guide\ndescription: Use this guide\n---\nGuide");
  await manager.reloadPlugins();
  expect(await manager.setPreference("guide", "enabled")).toMatchObject({ preference: "enabled", status: "installing", enabled: false });
  expect(manager.enabledPlugins()).toEqual([]);
  expect(manager.agentPluginSkillPaths()).toEqual([]);
  await manager.whenApplied();
  const first = manager.activeSource("guide");
  expect(first).toBeDefined();
  expect(manager.agentPluginSkillPaths()).toHaveLength(1);
  expect(manager.nativeContributions()).toEqual([]);
  await manager.setPreference("guide", "disabled");
  await manager.setPreference("guide", "enabled");
  expect(manager.activeSource("guide")).toBeUndefined();
  await manager.whenApplied();
  expect(manager.activeSource("guide")).toMatchObject({ identity: first!.identity });
  expect(manager.activeSource("guide")).not.toBe(first);
  await close();
  expect(manager.isEnabled("guide")).toBe(false);
});

it("distinguishes consent, installed execution and revoked registration even for a same-object Pi reinstall", async () => {
  const { manager, manifest, registry, approvals } = await fixture();
  const dir = manifest("echo", { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs" }, tools: { direct: ["echo_test"] } });
  writeFileSync(join(dir, "com.promi/main.mjs"), `
    import { defineExtension, defineTool, schema } from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
    import { registerToolModelFilters } from ${JSON.stringify(import.meta.resolve("@promi/runtime/plugins"))};
    export default host => {
      registerToolModelFilters(host, { echo_test: () => true });
      return defineExtension({ name: "plugin.echo", tools: [defineTool({ name: "echo_test", description: "Echo",
        parameters: schema.obj({}), async execute() { return {}; } })] });
    };`);
  await manager.reloadPlugins();
  expect(manager.problem("echo")).toBe(AWAITING_CODE_APPROVAL);
  expect(manager.snapshot()[0]).toMatchObject({ preference: "automatic", enabled: false, status: "disabled" });
  expect(manager.snapshot()[0]?.message).toBeUndefined();
  expect(await settingsPluginActivation.run("echo", () => manager.setPreference("echo", "enabled"))).toMatchObject({ status: "installing", enabled: false });
  expect(registry.snapshot().extension("plugin.echo")).toBeUndefined();
  await manager.whenApplied();
  const source = manager.activeSource("echo")!, extension = registry.snapshot().extension("plugin.echo")!;
  expect(manager.nativeContributions()).toEqual([extension]);
  expect(approvals.has(source)).toBe(true);
  expect(manager.toolExposure().direct).toEqual(["echo_test"]);
  expect(manager.toolModelFilters().has("echo_test")).toBe(true);
  const tools = [...extension.tools!];
  expect(manager.agentChange(tools, [])).toEqual({ tools, modelTools: [] });
  registry.uninstall(extension);
  registry.install(extension);
  expect(manager.source("echo")).toBe(source); // Classification/cleanup, not authority.
  expect(manager.ownsNativeTool("echo_test")).toBe(true);
  expect(manager.activeSource("echo")).toBeUndefined();
  expect(manager.nativeContributions()).toEqual([]);
  expect(manager.toolExposure().direct).toEqual([]);
  expect(manager.toolModelFilters().size).toBe(0);
  expect(manager.agentChange(tools, tools)).toEqual({ tools: [], modelTools: [] });
  await manager.reloadPlugins(true);
  expect(registry.snapshot().extension("plugin.echo")).toBe(extension);
  expect(manager.activeSource("echo")).toBeUndefined();
  registry.uninstall(extension);
  await manager.reloadPlugins(true);
  expect(manager.activeSource("echo")).toMatchObject({ identity: source.identity });
  expect(manager.activeSource("echo")).not.toBe(source);
  expect(manager.toolModelFilters().has("echo_test")).toBe(true);
});

it("does not transfer a queued Settings approval to changed code or persist a failed registration", async () => {
  const { manager, manifest, approvals } = await fixture();
  const dir = manifest("starter", { defaultEnabled: false, native: { contract: 1, entry: "./com.promi/main.mjs" } });
  const entry = join(dir, "com.promi/main.mjs");
  writeFileSync(entry, `export default () => ({ name: "plugin.starter" });`);
  await manager.reloadPlugins();
  const enable = () => settingsPluginActivation.run("starter", () => manager.setPreference("starter", "enabled"));
  const reviewed = manager.settingsTarget("starter");
  await enable();
  writeFileSync(entry, `export default () => ({ name: "plugin.wrong" });`);
  await manager.whenApplied();
  expect(manager.problem("starter")).toBe(AWAITING_CODE_APPROVAL);
  await expect(settingsPluginActivation.run(reviewed, () => manager.setPreference("starter", "enabled"))).rejects.toThrow("changed during approval");
  const changed = { plugin: "starter", root: dir, digest: sourceDigest(dir) };
  expect(approvals.has(changed)).toBe(false);
  await enable();
  await manager.whenApplied();
  expect(manager.problem("starter")).toMatch(/Plugin extension/);
  expect(approvals.has(changed)).toBe(false);
  expect(manager.activeSource("starter")).toBeUndefined();
});

it("retries withheld candidates on rediscovery without conflating discovery failure with code approval", async () => {
  const { manager, manifest } = await fixture();
  manifest("optional", { defaultEnabled: true, package: "./outside" });
  await manager.reloadPlugins();
  expect(manager.snapshot()[0]).toMatchObject({ enabled: false, status: "unavailable", preference: "automatic" });
  await expect(manager.setPreference("optional", "enabled")).rejects.toThrow(/Unsupported legacy/);
  manifest("optional", { defaultEnabled: true });
  await manager.reloadPlugins(true);
  expect(manager.snapshot()[0]).toMatchObject({ enabled: true, status: "enabled", preference: "automatic" });
  expect(manager.enabledPlugins()[0]?.source).toBe(manager.activeSource("optional"));
});
