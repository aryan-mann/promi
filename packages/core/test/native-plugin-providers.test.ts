// Native plugin model providers: a real NativePluginManager loads an approved plugin that uses the
// Pi provider compatibility API, and bindNativePluginProviders publishes it into real NativeModels.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { createModels } from "@promi/runtime/testing";
import { context, MemoryStorage } from "@promi/runtime/native";
import { InMemoryCredentialStore, InMemoryModelsStore, fauxProvider } from "@promi/runtime/models";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { NativeModelSettings } from "../src/core/models/settings.js";
import { NativeFileModelPreferences } from "../src/core/models/preferences.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { createPrivateCredentialResolver } from "../src/core/models/storage.js";
import { bindNativePluginProviders, composeNativePluginProvider } from "../src/core/system/plugins/providers.js";
import { readAgentPlugin } from "../src/core/system/plugins/manifest.js";
import { nativeCode, parseGitSource } from "../src/core/system/plugins/source.js";

const bg = context.BACKGROUND_CONTEXT;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); delete process.env.PROMI_TEST_ACME_KEY; });
const until = async (check: () => boolean, label: string) => {
  for (let i = 0; i < 200; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error(`Timed out waiting for ${label}`);
};
const chat = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100, ...extra });

it("publishes, refreshes, swaps and retires providers a plugin registers through the Pi compatibility API", async () => {
  process.env.PROMI_TEST_ACME_KEY = "acme-secret";
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-providers-"))); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "plugins"), plugin = join(discovery, "acme"); mkdirSync(join(plugin, "com.promi"), { recursive: true });
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "acme", description: "Plugin provider component",
    extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs", providers: ["acme-gw", "taken"] } } } }));
  writeFileSync(join(plugin, "com.promi/main.mjs"), `
import { defineExtension, createPiProviderCompat } from ${JSON.stringify(import.meta.resolve("@promi/runtime/plugins"))};
import { fauxProvider, fauxAssistantMessage } from ${JSON.stringify(import.meta.resolve("@promi/runtime/models"))};
const chat = ${chat.toString()};
export default async host => {
  const faux = fauxProvider({ api: "acme-chat", provider: "acme-gw" });
  faux.setResponses([fauxAssistantMessage("hello from acme"), fauxAssistantMessage("hello again")]);
  const pi = createPiProviderCompat(host);
  const config = models => ({ name: "Acme", baseUrl: "https://acme.invalid/v1", apiKey: "PROMI_TEST_ACME_KEY", api: "acme-chat",
    streamSimple: (model, context, options) => { globalThis.__acmeKeys.push(options?.apiKey); return faux.provider.streamSimple(model, context, options); },
    models, refreshModels: async () => [chat("acme-2"), chat("acme-native", { api: "openai-completions" })] });
  globalThis.__acmeKeys = [];
  globalThis.__acme = { register: models => pi.api.registerProvider("acme-gw", { ...config(models), name: "Acme Next", baseUrl: "https://next.invalid/v2" }) };
  const initial = config([chat("acme-1"), chat("unadapted", { api: "no-such-api" })]);
  globalThis.__acme.repeat = () => pi.api.registerProvider("acme-gw", initial);
  pi.api.registerProvider("acme-gw", initial);
  pi.api.registerProvider("undeclared", config([chat("x")]));
  pi.api.registerProvider("taken", config([chat("y")]));
  pi.api.registerCommand("acme-status", { description: "Acme status", handler: async (args, ctx) => ctx.ui.notify("ok " + args) });
  pi.finish();
  return defineExtension({ name: "plugin.acme" });
};`);
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const auth = new NativeModelAuth(config, new PrivateCredentialSlots(config));
  const host = new NativeModels(auth, { credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), authContext: { env: async () => undefined, fileExists: async () => false } });
  cleanup.push(() => host.close()); host.clearProviders();
  const settings = new NativeModelSettings(host, config, new NativeFileModelPreferences(paths.settingsFile), { offline: () => false }); cleanup.push(() => settings.close());
  settings.setProvider(fauxProvider({ provider: "taken" }).provider); // stands in for a built-in or models.json provider
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "component-no-tools" }) }); cleanup.push(() => runtime.close());
  const plugins = new NativePluginManager(paths, config, { ...runtime.pluginBindings(), consent: () => true,
    withIdleRebind: async publish => { if ((await runtime.engine.inspect(bg)).tasks.length) throw new Error("Component fixture cannot reload live native work"); await publish(); } });
  cleanup.push(() => plugins.close());
  const diagnostics: string[] = [];
  const binding = bindNativePluginProviders({ plugins: () => plugins, settings, resolver: createPrivateCredentialResolver(), onDiagnostic: message => diagnostics.push(message) });
  cleanup.push(() => binding.close()); binding.sync();

  await plugins.reloadPlugins();
  expect(plugins.isEnabled("acme"), plugins.problem("acme")).toBe(true);
  const ids = () => host.models.getModels("acme-gw").map(model => model.id).sort();
  // Registration adds the provider, then its refreshModels() list replaces the registered one.
  await until(() => ids().join() === "acme-2,acme-native", "the refreshed model list");
  (globalThis as { __acme?: { repeat(): void } }).__acme!.repeat();
  await new Promise<void>(resolve => queueMicrotask(resolve));
  expect(ids()).toEqual(["acme-2", "acme-native"]);
  expect(settings.providerOwner("acme-gw")).toEqual({ pluginId: "acme" });
  expect(settings.providerOwner("undeclared")).toBeUndefined();
  expect(settings.providerOwner("taken")).toEqual({});
  expect(diagnostics.some(m => m.includes("provider undeclared isn't listed"))).toBe(true);
  expect(diagnostics.some(m => m.includes("provider taken already exists"))).toBe(true);
  expect(diagnostics.some(m => m.includes("unadapted (no adapter for no-such-api)"))).toBe(true);

  // Requests use the plugin's own stream with the key resolved from the named environment variable.
  const acme2 = host.models.getModel("acme-gw", "acme-2")!;
  const reply = await host.models.completeSimple(acme2, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] });
  expect(reply.content).toEqual([{ type: "text", text: "hello from acme" }]);
  expect((globalThis as { __acmeKeys?: unknown[] }).__acmeKeys).toEqual(["acme-secret"]);

  // Re-registering swaps the models in place: the same registered provider keeps serving.
  const before = settings.providerOwner("acme-gw");
  (globalThis as { __acme?: { register(models: unknown[]): void } }).__acme!.register([chat("acme-3")]);
  await until(() => ids().join() === "acme-3", "the re-registered model list");
  expect(settings.providerOwner("acme-gw")).toEqual(before);
  expect(host.models.getProvider("acme-gw")).toMatchObject({ name: "Acme Next", baseUrl: "https://next.invalid/v2" });
  await until(() => settings.snapshot().some(p => p.id === "acme-gw" && p.name === "Acme Next"), "updated provider name");
  const again = await host.models.completeSimple(host.models.getModel("acme-gw", "acme-3")!, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] });
  expect(again.content).toEqual([{ type: "text", text: "hello again" }]);

  // Turning the plugin off removes its providers; the pre-existing provider is untouched.
  config.setPluginOverride("acme", false); await plugins.reloadPlugins();
  await until(() => settings.providerOwner("acme-gw") === undefined, "provider removal");
  expect(host.models.getModels("acme-gw")).toEqual([]);
  expect(settings.providerOwner("taken")).toEqual({});
});

it("keeps the original header policy while an asynchronous provider lookup is in flight", async () => {
  const handle = composeNativePluginProvider("test", { apiKey: "synthetic", headers: { generation: "first" } },
    { resolve: async () => "fixture" }, {});
  const pending = handle.provider.auth.apiKey!.resolve({ signal: new AbortController().signal,
    ctx: { env: async () => undefined, fileExists: async () => false } });
  handle.update({ headers: { generation: "second" }, authHeader: true });
  const resolved = await pending;
  expect(resolved?.auth.headers).toEqual({ generation: "first" });
});

it("maps classifiers and refuses models without an implementation", () => {
  const classify = async () => ({ ok: true }) as never;
  const handle = composeNativePluginProvider("gw", { baseUrl: "https://gw.invalid/v1", apiKey: "no-auth-required", api: "openai-responses",
    classifiers: { "typesafe-system-one": { classify } },
    models: [chat("c1"), { id: "jev", name: "Jev", type: "classifier", api: "typesafe-system-one", input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000 },
      { id: "clef", name: "Clef", type: "classifier", api: "cloudflare-workers-ai-system-one", input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000 }] },
  createPrivateCredentialResolver());
  expect(handle.provider.getModels().map(m => m.id)).toEqual(["c1"]);
  expect(handle.provider.getAllModels!().map(m => m.id)).toEqual(["c1", "jev"]);
  expect(handle.dropped).toEqual(["clef (no classifier for cloudflare-workers-ai-system-one)"]);
  expect(() => composeNativePluginProvider("bad", { api: "openai-responses", models: [chat("m")] }, createPrivateCredentialResolver())).toThrow(/baseUrl/);
});

it("runs an unmodified Pi provider package named by a legacy com.promi.package", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-pi-package-"))); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "plugins"), plugin = join(discovery, "legacy-gw"), pkg = join(plugin, "com.promi", "provider");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "legacy-gw", description: "Pi provider package",
    extensions: { "com.promi": { defaultEnabled: true, package: "./com.promi/provider" } } }));
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "legacy-gw", type: "module", pi: { extensions: ["./index.mjs"] } }));
  writeFileSync(join(pkg, "index.mjs"), `
const chat = ${chat.toString()};
export default function (pi) {
  pi.registerProvider("legacy-gw", { baseUrl: "https://gw.invalid/v1", apiKey: "no-auth-required", api: "openai-completions", models: [chat("l1")] });
  pi.registerCommand("legacy-status", { description: "Status", handler: async () => {} });
  try { pi.registerTool({}); } catch (error) { globalThis.__legacyToolError = error.message; }
}`);
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const auth = new NativeModelAuth(config, new PrivateCredentialSlots(config));
  const host = new NativeModels(auth, { credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), authContext: { env: async () => undefined, fileExists: async () => false } });
  cleanup.push(() => host.close()); host.clearProviders();
  const settings = new NativeModelSettings(host, config, new NativeFileModelPreferences(paths.settingsFile), { offline: () => false }); cleanup.push(() => settings.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "component-no-tools" }) }); cleanup.push(() => runtime.close());
  const consented: string[] = [];
  // Model provider plugins that are on by default turn on without the code prompt (which denies here).
  const plugins = new NativePluginManager(paths, config, { ...runtime.pluginBindings(), consent: source => { consented.push(source.digest); return false; },
    withIdleRebind: async publish => { await publish(); } });
  cleanup.push(() => plugins.close());
  const binding = bindNativePluginProviders({ plugins: () => plugins, settings, resolver: createPrivateCredentialResolver(), onDiagnostic: () => {} });
  cleanup.push(() => binding.close()); binding.sync();
  await plugins.reloadPlugins();
  expect(plugins.isEnabled("legacy-gw"), plugins.problem("legacy-gw")).toBe(true);
  await until(() => host.models.getModels("legacy-gw").length === 1, "the Pi package provider");
  expect(settings.providerOwner("legacy-gw")).toEqual({ pluginId: "legacy-gw" });
  expect((globalThis as { __legacyToolError?: string }).__legacyToolError).toBe("pi.registerTool() isn't supported for Pi provider packages in Promi");

  // The package's code is part of its source: editing it in place is refused.
  writeFileSync(join(pkg, "index.mjs"), "export default function () {}");
  await plugins.reloadPlugins();
  expect(plugins.problem("legacy-gw")).toContain("changed in place");
  await until(() => settings.providerOwner("legacy-gw") === undefined, "provider removal");
  expect(consented).toHaveLength(0);
});

it("resolves git: Pi packages only from an existing checkout at the pinned commit", () => {
  expect(parseGitSource("git:git@github.com:cohere-ai/pi-provider@0ee12363b45e")).toEqual({ host: "github.com", path: "cohere-ai/pi-provider", ref: "0ee12363b45e" });
  expect(parseGitSource("git:https://github.com/owner/repo.git")).toEqual({ host: "github.com", path: "owner/repo" });
  expect(parseGitSource("git:github.com/owner/../x")).toBeUndefined();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-pi-git-"))); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const plugin = join(root, "gw"); mkdirSync(plugin);
  const sha = "0ee12363b45e1012718404517361ef16cf1babf6";
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "gw", description: "Git Pi package", extensions: { "com.promi": { package: `git:git@github.com:acme/gw@${sha}` } } }));
  const read = () => nativeCode(readAgentPlugin(plugin, "Synthetic", () => {})!, { agentDir: join(root, "agent") });
  expect(read().problem).toContain("isn't installed");
  const checkout = join(root, "agent", "git", "github.com", "acme", "gw"); mkdirSync(join(checkout, ".git"), { recursive: true });
  writeFileSync(join(checkout, "package.json"), "{}");
  writeFileSync(join(checkout, ".git", "HEAD"), "1111111111111111111111111111111111111111\n");
  expect(read().problem).toContain("pins 0ee12363b45e");
  writeFileSync(join(checkout, ".git", "HEAD"), "ref: refs/heads/main\n"); mkdirSync(join(checkout, ".git", "refs", "heads"), { recursive: true });
  writeFileSync(join(checkout, ".git", "refs", "heads", "main"), sha + "\n");
  expect(read()).toEqual({ declaration: { contract: 1, entry: "./com.promi/pi-package.mjs" }, piPackage: checkout });
});
