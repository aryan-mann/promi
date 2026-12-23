import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { MemoryStorage } from "@promi/runtime/native";
import { fauxProvider, InMemoryCredentialStore, InMemoryModelsStore } from "@promi/runtime/models";
import { afterEach, expect, it } from "vitest";
import { ChatModels } from "../src/core/chats/service/models.js";
import { SessionStore } from "../src/core/chats/session-store.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeFileModelPreferences } from "../src/core/models/preferences.js";
import { NativeModelSettings } from "../src/core/models/settings.js";
import { createNativeSecurityJudge } from "../src/core/security/judge-binding.js";
import { bg, ProductChat, rowIdentity } from "../src/core/system/product-tools/state.js";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "promi-ownership-models-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const paths = createAppPaths({ home: root, env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  mkdirSync(paths.agentDir, { recursive: true, mode: 0o700 });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => config.close());
  const host = new NativeModels(new NativeModelAuth(config), {
    credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  cleanup.push(() => host.close());
  host.clearProviders();
  const preferences = new NativeFileModelPreferences(paths.settingsFile);
  const settings = new NativeModelSettings(host, config, preferences, { offline: () => true });
  cleanup.push(() => settings.close());
  const { provider } = fauxProvider({ provider: "test", models: [
    { id: "default", reasoning: true }, { id: "family/plain", reasoning: false },
  ] });
  settings.setProvider(provider);
  await settings.selectModel("test", "default");
  return { settings, config, host, preferences, provider, paths };
}

it("keeps an exact chat choice ahead of the default; only Settings can enable a hidden model", async () => {
  const { settings, preferences } = await fixture();
  const plain = { provider: "test", id: "family/plain" };
  const chosen = { provider: "test", id: "default" };
  await settings.update("test", { models: { [plain.id]: false } });
  expect(settings.resolveChatModel()).toEqual(chosen);
  expect(settings.resolveChatModel(undefined, "test/family/plain")).toEqual(plain);
  expect(settings.resolveChatModel(undefined, "broken")).toBeUndefined();
  expect(settings.resolveChatModel(plain, "test/default")).toEqual(plain);
  expect(settings.canUseChatModel(plain)).toBe(false);
  expect(() => settings.rememberModelSelection("test", plain.id, "off")).toThrow("unavailable");
  expect(settings.chosenModel()).toEqual(chosen);

  await settings.selectModel("test", plain.id);
  expect(settings.canUseChatModel(plain, "off")).toBe(true);
  expect(settings.defaultThinkingLevel("test", plain.id, "high")).toBe("off");
  expect(settings.canUseChatModel(plain, "high")).toBe(false);
  expect(() => settings.selectEffort("test", plain.id, "high")).toThrow("not available");
  await settings.update("test", { models: { [plain.id]: false } });
  expect(settings.chosenModel()).toBeUndefined();
  expect(settings.canUseChatModel(chosen)).toBe(true);
  expect(preferences.read()).toEqual({ provider: "test", modelId: plain.id, thinkingLevel: "off" });
});

it("only fills an empty chat and never overwrites a disabled durable choice, even before metadata catches up", async () => {
  const { settings, host, paths } = await fixture();
  const store = SessionStore.load(paths.databaseFile);
  cleanup.push(() => store.close());
  const native = await PromiRuntime.open(new MemoryStorage(), {
    models: host.models, extensions: [], policy: async () => ({ kind: "deny", revision: "test" }),
  });
  cleanup.push(() => native.close());
  const defaults = { model: { provider: "test", modelId: "default" } };
  const chats = new ChatModels({ modelSettings: settings, native, store, lifecycle: new LifecycleGate(), defaults }, {
    require: id => store.get(id)!, changed: () => {}, assertHistoricalMutationAllowed: async () => {},
  });
  const plain = { provider: "test", modelId: "family/plain" };
  await settings.update("test", { models: { [plain.modelId]: false } });
  for (const id of ["empty", "existing", "stored-only"]) {
    const row = store.upsert({ id, sessionFile: "", kind: "chat", title: id, createdAt: 1, updatedAt: 1,
      ...(id === "stored-only" ? { modelRef: "test/family/plain" } : {}) });
    const c = await native.create(id, { model: id === "existing" ? plain : null });
    await c.commit(async tx => {
      Object.assign(await tx.doc(ProductChat, c.id), { phase: "ready", publicId: id, rowIdentity: rowIdentity(row) });
    }, bg);
    await chats.inheritChatModel(id);
    const model = (await c.agent(bg)).model;
    const admit = () => c.commit(tx => chats.assertNativeScheduleModel(tx, c.id, id), bg);
    if (id === "empty") {
      expect(model).toEqual(defaults.model);
      expect(store.get(id)?.modelRef).toBe("test/default");
      await admit();
    } else if (id === "existing") {
      expect(model).toEqual(plain);
      expect(store.get(id)?.modelRef).toBeUndefined();
      await expect(admit()).rejects.toThrow("no fallback");
      await expect(chats.configureChat(id, undefined, "high")).rejects.toThrow("chat model changed");
    } else {
      expect(model).toBeUndefined();
      expect(store.get(id)?.modelRef).toBe("test/family/plain");
      await expect(admit()).rejects.toThrow("Choose a model");
    }
  }
});

it("rechecks provider replacement and overrides without treating visibility as chat or judge authorization", async () => {
  const { settings, config, provider, host } = await fixture();
  const model = { provider: "test", id: "default" };
  const judge = createNativeSecurityJudge(host.models, settings.judgePolicy);
  expect(judge.fallbackAvailable?.("test/default")).toBe(true);
  expect(judge.available?.("test/default")).toBe(false); // not a classifier
  config.update({ models: { providerOverrides: { test: true, other: true } } });
  expect(settings.judgePolicy.allowed("other")).toBe(true);
  expect(settings.judgePolicy.configured("other")).toBe(false);
  settings.setProvider(provider); // even the same object invalidates the old auth epoch
  expect(settings.canUseChatModel(model)).toBe(false);
  expect(judge.fallbackAvailable?.("test/default")).toBe(false);
  await settings.refreshMetadata("test");
  expect(settings.canUseChatModel(model)).toBe(true);
  expect(judge.fallbackAvailable?.("test/default")).toBe(true);
  config.update({ models: { providerOverrides: { test: false, other: false } } });
  expect(settings.isProviderAllowedForNonChat("other", () => true)).toBe(false);
  expect(settings.canUseChatModel(model)).toBe(false);
  expect(judge.fallbackAvailable?.("test/default")).toBe(false);
  expect(settings.chosenModel()).toBeUndefined();
});
