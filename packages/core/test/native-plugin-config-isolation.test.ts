import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { createModels } from "@promi/runtime/testing";
import { PromiRuntime } from "@promi/runtime";
import { MemoryStorage } from "@promi/runtime/native";
import { afterEach, describe, expect, it } from "vitest";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { PluginPublicationDeferred } from "../src/core/system/product-tools/platform-publication.js";
import { ProductConfigStore } from "../src/core/config/store.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function plugin(discovery: string, log: string, id: string) {
  const root = join(discovery, id);
  mkdirSync(join(root, "com.promi"), { recursive: true });
  writeFileSync(join(root, "com.promi/main.mjs"), `import {defineExtension,section} from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
import {appendFileSync} from 'node:fs';
appendFileSync(${JSON.stringify(log)}, 'import:${id}\\n');
export default host => defineExtension({name:'plugin.${id}', sections:[section(host.info.sectionPrefix+'guide',()=>'${id} '+host.settings().label)]});`);
  writeFileSync(join(root, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: id, description: "Settings isolation fixture",
    extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs" },
      configuration: { schema: { type: "object", properties: { label: { type: "string", title: "Label", description: "Shown in guidance", default: "A" } }, required: [], additionalProperties: false } } } } }));
}

async function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "promi-plugin-isolation-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "discovery"), log = join(root, "events");
  writeFileSync(log, "");
  plugin(discovery, log, "alpha"); plugin(discovery, log, "beta");
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => config.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [], policy: async () => ({ kind: "allow", revision: "test" }) });
  cleanup.push(() => runtime.close());
  let defer = false, deferrals = 0;
  const manager = new NativePluginManager(paths, config, { ...runtime.pluginBindings(), consent: () => true,
    withIdleRebind: async (publish, options) => {
      if (defer && options?.onlyIfIdle) { deferrals++; throw new PluginPublicationDeferred("Chats are busy"); }
      await publish();
    } });
  cleanup.push(() => manager.close());
  await manager.reloadPlugins();
  expect(manager.isEnabled("alpha"), manager.problem("alpha")).toBe(true);
  expect(manager.isEnabled("beta"), manager.problem("beta")).toBe(true);
  const imports = (id: string) => readFileSync(log, "utf8").split("\n").filter(line => line === `import:${id}`).length;
  return { config, manager, imports, deferrals: () => deferrals, setDefer: (value: boolean) => { defer = value; } };
}

describe("plugin settings isolation", () => {
  it("saving one plugin's settings keeps every other plugin current and reloads only that plugin", async () => {
    const f = await fixture(), alpha = f.manager.source("alpha")!, beta = f.manager.source("beta")!;
    const proof = f.manager.captureSource(alpha);
    // Several writes for another plugin are each observed and leave alpha's source and proof current.
    for (const label of ["B1", "B2", "B3"]) f.config.setPluginConfiguration("beta", { label });
    expect(f.manager.isEnabled("alpha")).toBe(true);
    expect(() => proof.assertCurrent()).not.toThrow();
    expect(f.manager.isEnabled("beta")).toBe(false); // Its own source is pinned to the old settings.

    await f.manager.update("beta", { configuration: { label: "B4" } }, { waitForApply: true });
    expect(f.manager.source("alpha")).toBe(alpha);
    expect(f.manager.source("beta")).not.toBe(beta);
    expect(f.manager.isEnabled("beta")).toBe(true);
    expect(f.manager.configuration("beta")).toEqual({ label: "B4" });
    expect(() => proof.assertCurrent()).not.toThrow();
    expect(proof.signal.aborted).toBe(false);
    expect([f.imports("alpha"), f.imports("beta")]).toEqual([1, 2]);
  }, 60_000);

  it("still revokes a plugin whose own settings go A -> B -> A", async () => {
    const f = await fixture(), proof = f.manager.captureSource(f.manager.source("alpha")!);
    f.config.setPluginConfiguration("alpha", { label: "B" });
    f.config.setPluginConfiguration("alpha", { label: "A" });
    expect(f.manager.isEnabled("alpha")).toBe(false);
    expect(() => proof.assertCurrent()).toThrow();
    expect(f.manager.isEnabled("beta")).toBe(true);
  }, 60_000);

  it("keeps other plugins' publication proofs while a toggle waits for chats, then applies only that toggle", async () => {
    const f = await fixture(), alpha = f.manager.source("alpha")!, proof = f.manager.captureSource(alpha);
    f.setDefer(true);
    await f.manager.update("beta", { preference: "disabled" });
    await expect.poll(() => f.deferrals(), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    expect(() => proof.assertCurrent()).not.toThrow();
    expect(f.manager.isEnabled("alpha")).toBe(true);

    expect(f.manager.snapshot().find(p => p.id === "beta")?.status).toBe("installing");
    f.setDefer(false);
    await expect.poll(() => f.manager.snapshot().find(p => p.id === "beta")?.status, { timeout: 10_000 }).toBe("disabled");
    await f.manager.whenSettled();
    expect(f.manager.source("alpha")).toBe(alpha);
    expect(() => proof.assertCurrent()).not.toThrow();
    expect(f.imports("alpha")).toBe(1);
  }, 60_000);

  it("explicit Reload still replaces every source and revokes their proofs", async () => {
    const f = await fixture(), alpha = f.manager.source("alpha")!, proof = f.manager.captureSource(alpha);
    await f.manager.reloadPlugins();
    expect(f.manager.source("alpha")).not.toBe(alpha);
    expect(() => proof.assertCurrent()).toThrow();
    expect([f.imports("alpha"), f.imports("beta")]).toEqual([2, 2]);
  }, 60_000);
});
