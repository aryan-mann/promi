import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { afterEach, expect, it, vi } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";
import type { PreparedConfigMutation } from "../src/core/config/registry.js";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

// Document policy units. No real actor, approval receipt or product side effects.
function fixture(modelEnabled?: (provider: string, id: string) => boolean) {
  const home = mkdtempSync(join(tmpdir(), "promi-ownership-config-"));
  const paths = createAppPaths({ home, env: {} });
  const refresh = vi.fn(() => undefined);
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: refresh });
  if (modelEnabled) config.setModelAvailability(modelEnabled);
  cleanup.push(() => { config.close(); rmSync(home, { recursive: true, force: true }); });
  const catalogue = config.catalogue<PreparedConfigMutation>([], {
    signal: new AbortController().signal, documentPlan: prepared => prepared,
  });
  const published = vi.fn();
  config.subscribe(published);
  return { config, catalogue, refresh, published, paths, stored: () => readFileSync(paths.configFile, "utf8") };
}

it("prepares shared settings identically and publishes all app effects only after one durable save", async () => {
  const { config, catalogue, refresh, published, stored } = fixture();
  const zone = await catalogue.prepare("core.timezone", "set", { value: "UTC" });
  const sandbox = config.prepareConfigMutation("core.sandbox", "update", { passGithubToken: true });
  const dictation = { vocabulary: [{ text: "Promi", soundsLike: [] }, { text: "promi", soundsLike: [] }] };
  const vocabulary = await catalogue.prepare("core.dictation", "set", dictation);
  expect(published).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  const state = config.update({ timezone: "UTC", initializeTimezone: "Europe/London", sandbox: { passGithubToken: true }, dictation });
  expect(state.value.timezone).toBe("UTC");
  expect(state.value.sandbox).toEqual(sandbox.value);
  expect(state.value.dictation).toEqual(vocabulary.value);
  expect(state.value.dictation.vocabulary).toHaveLength(1);
  expect(JSON.parse(stored()).configs[zone.key]).toEqual({ value: zone.value, revision: 1, schemaVersion: zone.schemaVersion });
  expect(published).toHaveBeenCalledOnce();
  expect(zone.effects).toEqual(["reload-extensions"]);
  expect(published).toHaveBeenCalledWith(expect.arrayContaining([...zone.effects, ...sandbox.effects]));
  expect(refresh).toHaveBeenCalledOnce();
  expect(() => config.commitConfigMutation(vocabulary)).toThrow(/changed/);
  published.mockClear();
  const initialized = config.update({ initializeTimezone: "Europe/London", sandbox: {} });
  expect(initialized.value.timezone).toBe("UTC");
  expect(initialized.revisions[zone.key]).toBe(2);
  expect(published).toHaveBeenCalledWith(["abort-bash", "refresh-credentials"]);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("checks both selector revision inputs and rejects an invalid batch without publication or credential refresh", async () => {
  const { config, catalogue, stored, published, refresh } = fixture();
  const key = "core.model_selector";
  const modelSelector = { enabled: true, expectedRevision: 1 };
  const before = stored();
  await expect(catalogue.prepare(key, "set", modelSelector, 0)).rejects.toThrow(/another window/);
  await expect(catalogue.prepare(key, "set", { ...modelSelector, expectedRevision: 0 }, 1)).rejects.toThrow(/changed/);
  expect(() => config.update({ sandbox: { passGithubToken: true }, modelSelector })).toThrow(/another window/);
  expect(() => config.update({ sandbox: { passGithubToken: true }, voice: { provider: "openai", model: "not-offered" } })).toThrow(/offer/);
  expect(stored()).toBe(before);
  expect(refresh).not.toHaveBeenCalled();
  expect(published).not.toHaveBeenCalled();
  const change = await catalogue.prepare(key, "set", { ...modelSelector, expectedRevision: 0 });
  expect(config.commitConfigMutation(change)).toMatchObject({ revision: 1, value: { enabled: true } });
  expect(config.snapshot().value.modelSelector).not.toHaveProperty("expectedRevision");
});

it("preserves host-only merges, setup reservation, and read-only or internal tool projections", async () => {
  const { config, catalogue, stored } = fixture();
  config.setPluginConfiguration("sample", { size: 2 });
  config.update({ models: { providerOverrides: { sample: false } } });
  const patch = { plugins: { configurations: { sample: { visible: true } } }, models: { modelOverrides: { "sample/foo": true } } };
  const owner = Symbol("setup");
  config.reservePluginSetup(owner);
  const before = stored();
  expect(() => config.update(patch)).toThrow(/Plugin setup/);
  expect(stored()).toBe(before);
  config.releasePluginSetup(owner);
  const { value } = config.update(patch);
  expect(value.plugins.configurations.sample).toEqual({ size: 2, visible: true });
  expect(value.models).toEqual({ providerOverrides: { sample: false }, modelOverrides: { "sample/foo": true } });
  for (const key of ["core.models", "core.plugins", "core.credential_routes"]) {
    expect(await catalogue.describe(key)).toMatchObject({ mutations: [], operations: { mutations: {} } });
    await expect(catalogue.prepare(key, "create", {})).rejects.toThrow(/no mutation/);
  }
  expect(config.describeConfig("core.credential_routes").mutations).toContain("create");
  for (const key of ["core.sandbox", "core.private_credentials", "core.personalization"]) {
    await expect(catalogue.describe(key)).rejects.toThrow(/Unknown config/);
  }
});

it("requires enabled models on both paths for presets and compaction, not repairable selector pairs", async () => {
  const model = "sample/team/model";
  let enabled = false;
  const { config, catalogue } = fixture((provider, id) => enabled && provider === "sample" && id === "team/model");
  const type = { ...config.subagentTypes()[0]!, name: "custom", model };
  const patch = { subagents: { put: type }, compaction: { model } };
  expect(() => config.update({ subagents: patch.subagents })).toThrow(/disabled/);
  expect(() => config.update({ compaction: patch.compaction })).toThrow(/disabled/);
  await expect(catalogue.prepare("core.subagents", "put", { type })).rejects.toThrow(/disabled/);
  await expect(catalogue.prepare("core.compaction", "set", { model })).rejects.toThrow(/disabled/);
  config.update({ modelSelector: { pairs: [{ model, thinking: "off" }] } });
  enabled = true;
  const next = await catalogue.prepare("core.subagents", "put", { type });
  expect(config.update(patch).value.subagents).toEqual(next.value);
  const removed = await catalogue.prepare("core.subagents", "remove", { name: type.name });
  expect(config.update({ subagents: { remove: type.name } }).value.subagents).toEqual(removed.value);
});

it("does not refresh credentials or announce effects if durable replacement fails", () => {
  const { config, paths, published, refresh } = fixture();
  const before = config.snapshot();
  renameSync(paths.configFile, `${paths.configFile}.before`);
  mkdirSync(paths.configFile);
  expect(() => config.update({ sandbox: { passGithubToken: true }, timezone: "UTC" })).toThrow(/unreadable/);
  expect(config.snapshot()).toEqual(before);
  expect(refresh).not.toHaveBeenCalled();
  expect(published).not.toHaveBeenCalled();
});

it("rejects contradictory model changes in either field order and rechecks live visibility after approval", async () => {
  let enabled = true;
  const { config, catalogue, published, stored } = fixture(() => enabled);
  const model = "sample/team/model";
  const type = { ...config.subagentTypes()[0]!, name: "custom", model };
  const visibility = { modelOverrides: { [model]: false } };
  const before = stored();
  expect(() => config.update({ compaction: { model }, models: visibility })).toThrow(/disabled/);
  expect(() => config.update({ models: { providerOverrides: { sample: false } }, subagents: { put: type } })).toThrow(/disabled/);
  const compaction = await catalogue.prepare("core.compaction", "set", { model });
  const agent = await catalogue.prepare("core.subagents", "put", { type });
  enabled = false;
  for (const change of [compaction, agent]) expect(() => config.commitConfigMutation(change)).toThrow(/disabled/);
  expect(stored()).toBe(before);
  expect(published).not.toHaveBeenCalled();
  enabled = true;
  config.update({ subagents: { put: type }, compaction: { model } });
  enabled = false;
  const { value } = config.update({ models: visibility, compaction: { thinking: "low" }, subagents: { put: { ...type, enabled: false } } });
  expect(value.compaction).toEqual({ model, thinking: "low" });
  expect(value.subagents?.types).toContainEqual({ ...type, enabled: false });
});

it("never publishes an unsafe revision, even for an app-only merge within a batch", async () => {
  const { config, catalogue, paths, stored, published } = fixture();
  const file = JSON.parse(stored());
  for (const key of ["core.models", "core.dictation"]) file.configs[key].revision = Number.MAX_SAFE_INTEGER;
  writeFileSync(paths.configFile, JSON.stringify(file));
  config.reload();
  const before = stored();
  published.mockClear();
  await expect(catalogue.prepare("core.dictation", "set", { language: "fr" })).rejects.toThrow(/exhausted/);
  expect(() => config.update({ timezone: "UTC", models: { providerOverrides: { sample: true } } })).toThrow(/exhausted/);
  expect(stored()).toBe(before);
  expect(published).not.toHaveBeenCalled();
});
