import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import {
  InMemoryCredentialStore, InMemoryModelsStore, createProvider, fauxProvider, openaiProvider,
  type AuthOperationOptions, type Provider,
} from "@promi/runtime/models";
import { modelProviderStateSchema, modelCatalogRefreshResultSchema } from "@promi/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";
import { NativeModelSettings, modelEnabledByDefault } from "../src/core/models/settings.js";
import { NativeFileModelPreferences } from "../src/core/models/preferences.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { CredentialVault } from "../src/core/vault/store.js";

// Actual native Models, providers, config, preferences and Vault; no registry/runtime doubles.
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
class ObservedCredentials extends InMemoryCredentialStore {
  reads: string[] = [];
  override read(id: string, options?: AuthOperationOptions) { this.reads.push(id); return super.read(id, options); }
}
async function fixture(options: { offline?: () => boolean; timeoutMs?: number; isolateCatalog?: boolean } = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-native-settings-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  await mkdir(paths.agentDir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanups.push(() => config.close());
  const slots = new PrivateCredentialSlots(config), auth = new NativeModelAuth(config, slots);
  const credentials = new ObservedCredentials();
  const modelsStore = new InMemoryModelsStore();
  const env = new Map<string, string>();
  const host = new NativeModels(auth, { credentials, modelsStore, authContext: { env: async name => env.get(name), fileExists: async () => false } });
  cleanups.push(() => host.close());
  // Network-enabled catalogue cases contain only explicitly synthetic providers.
  if (options.isolateCatalog) host.clearProviders();
  const preferences = new NativeFileModelPreferences(paths.settingsFile);
  const settings = new NativeModelSettings(host, config, preferences, options);
  cleanups.push(() => settings.close());
  const row = (id: string) => {
    const value = settings.snapshot().find(p => p.id === id);
    if (!value) throw new Error("Missing fixture provider"); return modelProviderStateSchema.parse(value);
  };
  return { root, paths, config, slots, auth, host, credentials, modelsStore, preferences, settings, row, env };
}
function scripted(id = "scripted", count = 2) {
  return fauxProvider({ provider: id, models: Array.from({ length: count }, (_, i) => ({ id: `m${i.toString().padStart(2, "0")}`, name: `Model ${i.toString().padStart(2, "0")}`, reasoning: i % 2 === 0 })) });
}
function dynamic(id: string, fetchModels: NonNullable<Parameters<typeof createProvider>[0]["fetchModels"]>): Provider {
  const faux = scripted(id);
  return createProvider({ id, name: id, auth: faux.provider.auth, models: [],
    api: { stream: faux.provider.stream, streamSimple: faux.provider.streamSimple }, fetchModels });
}

function expectSnapshotEligibility(settings: NativeModelSettings, providers: readonly string[]) {
  const rows = settings.snapshot();
  for (const id of providers) {
    const row = rows.find(candidate => candidate.id === id);
    expect(settings.isAllowed(id)).toBe(Boolean(row?.enabled));
    const candidates = new Set([row?.models[0]?.id, row?.models.at(-1)?.id,
      row?.models.find(model => model.enabled)?.id, row?.models.find(model => !model.enabled)?.id, "missing-model"]);
    for (const modelId of candidates) {
      if (modelId !== undefined) expect(settings.isAllowed(id, modelId)).toBe(Boolean(row?.enabled && row.models.some(model => model.id === modelId && model.enabled)));
    }
  }
}

describe("NativeModelSettings requested-provider projection", () => {
  it("matches full rows through default ranking, overrides, removal and same-object A-B-A", async () => {
    const f = await fixture({ isolateCatalog: true });
    const a = scripted("target", 25), b = scripted("target", 3);
    f.settings.setProvider(a.provider, { pluginId: "projection-fixture" });
    await f.settings.refreshMetadata();
    expectSnapshotEligibility(f.settings, ["target", "absent", ""]);
    expect(f.settings.isAllowed("target", "m04")).toBe(true);
    expect(f.settings.isAllowed("target", "m05")).toBe(false);
    f.config.update({ models: { modelOverrides: { "target/m00": false, "target/m24": true } } });
    expectSnapshotEligibility(f.settings, ["target", "absent"]);
    expect(f.settings.isAllowed("target", "m00")).toBe(false);
    expect(f.settings.isAllowed("target", "m24")).toBe(true);
    f.config.update({ models: { providerOverrides: { target: false } } });
    expectSnapshotEligibility(f.settings, ["target"]);
    expect(f.settings.isAllowed("target")).toBe(false);
    f.config.update({ models: { providerOverrides: { target: true } } });
    f.settings.setProvider(b.provider);
    await f.settings.refreshMetadata();
    expectSnapshotEligibility(f.settings, ["target"]);
    expect(f.settings.isAllowed("target", "m24")).toBe(false);
    f.settings.setProvider(a.provider); // exact original provider object, new native registration epoch
    await f.settings.refreshMetadata();
    expectSnapshotEligibility(f.settings, ["target"]);
    expect(f.settings.isAllowed("target", "m24")).toBe(true);
    expect(() => f.auth.catalog("target")).toThrow(); // restored object is not promoted to native provenance
    f.settings.deleteProvider("target");
    expectSnapshotEligibility(f.settings, ["target", "absent"]);
    expect(f.settings.isAllowed("target")).toBe(false);
  });

  it("reprojects live provider metadata and ignores caller mutations of returned rows", async () => {
    const f = await fixture({ isolateCatalog: true }), faux = scripted("mutable");
    let visible = [...faux.models];
    // Only the provider boundary is synthetic. The native Models/authority remain real.
    const provider: Provider = { ...faux.provider, getModels: () => visible, getAllModels: () => visible };
    f.settings.setProvider(provider);
    await f.settings.refreshMetadata();
    expect(f.settings.isAllowed("mutable", "m01")).toBe(true);
    const borrowed = f.settings.snapshot().find(row => row.id === "mutable");
    if (!borrowed) throw new Error("Missing mutable fixture provider");
    borrowed.enabled = false;
    for (const model of borrowed.models) model.enabled = false;
    expectSnapshotEligibility(f.settings, ["mutable"]);
    expect(f.settings.isAllowed("mutable", "m01")).toBe(true);
    visible = visible.filter(model => model.id !== "m01");
    expectSnapshotEligibility(f.settings, ["mutable"]);
    expect(f.settings.isAllowed("mutable", "m01")).toBe(false);
    visible = [...faux.models];
    expectSnapshotEligibility(f.settings, ["mutable"]);
    expect(f.settings.isAllowed("mutable", "m01")).toBe(true);
  });

  it("does not project unrelated provider sources, while public snapshot still projects every row", async () => {
    const f = await fixture({ isolateCatalog: true });
    f.settings.setProvider(scripted("target").provider);
    f.settings.setProvider(scripted("unrelated").provider);
    await f.settings.refreshMetadata();
    const before = f.settings.snapshot();
    // Observation only: spy calls through the actual NativeModelAuth implementation.
    // Do not replace Models, an issuer, a source guard or the eligibility predicate.
    const admission = vi.spyOn(f.auth, "admit");
    try {
      expect(f.settings.isAllowed("target", "m00")).toBe(true);
      expect(admission.mock.calls.length).toBeGreaterThan(0);
      expect(admission.mock.calls.every(([id]) => id === "target")).toBe(true);
      admission.mockClear();
      expect(f.settings.isAllowed("absent", "m00")).toBe(false);
      expect(admission).not.toHaveBeenCalled();
      expect(f.settings.snapshot()).toEqual(before);
      expect(new Set(admission.mock.calls.map(([id]) => id))).toEqual(new Set(["target", "unrelated"]));
    } finally { admission.mockRestore(); }
  });

  it("keeps explicit enabled-but-unconfigured eligibility semantics and fresh preference failure/close behavior", async () => {
    const f = await fixture();
    f.config.update({ models: { providerOverrides: { openai: true } } });
    expect(f.row("openai").configured).toBe(false);
    expectSnapshotEligibility(f.settings, ["openai", "absent"]);
    expect(f.settings.isAllowed("openai")).toBe(true); // do not silently add configured/available to this predicate
    await writeFile(f.paths.settingsFile, "{broken");
    expect(() => f.settings.snapshot()).toThrow("Repair");
    expect(() => f.settings.isAllowed("absent")).toThrow("Repair"); // shared preference read is not bypassed
    f.settings.close();
    expect(f.settings.snapshot()).toEqual([]);
    expect(f.settings.isAllowed("openai")).toBe(false);
    expect(f.settings.isAllowed("absent", "missing-model")).toBe(false);
  });
});

describe("NativeModelSettings product workflows", () => {
  it("reports replaced provider provenance before any Vault slot selection", async () => {
    const f = await fixture();
    await f.settings.refreshMetadata();
    expect(f.auth.selected("openai")).toBe(false);
    expect(f.row("openai").privateCredential?.status).not.toBe("unsupported");
    f.settings.setProvider(openaiProvider());
    await f.settings.refreshMetadata();
    expect(f.auth.selected("openai")).toBe(false);
    expect(() => f.auth.catalog("openai")).toThrow();
    expect(f.row("openai").privateCredential?.status).toBe("unsupported");
  });
  it("exposes the real native OpenAI ChatGPT OAuth capability without initiating sign-in", async () => {
    const f = await fixture();
    expect(openaiProvider().auth.oauth?.login).toBeTypeOf("function");
    const row = f.row("openai");
    expect(row.supportsOAuth).toBe(true);
    expect(row.oauth).toBeUndefined();
    expect(row.configured).toBe(false);
    expect(f.settings.chosenModel()).toBeUndefined();
  });
  it("keeps alphabetical default five, explicit disabled state, model selection and effort availability", async () => {
    const f = await fixture(), faux = scripted("scripted", 25);
    f.settings.setProvider(faux.provider, { pluginId: "fixture-plugin" });
    await f.settings.refreshMetadata();
    expect(f.row("scripted").pluginId).toBe("fixture-plugin");
    expect(f.row("scripted").models.filter(m => m.enabled).map(m => m.id)).toEqual(["m00", "m01", "m02", "m03", "m04"]);
    expect(f.settings.chosenModel()).toBeUndefined();
    f.config.update({ modelSelector: { enabled: true, pairs: [{ model: "scripted/m24", thinking: "high" }, { model: "missing/model", thinking: "off" }] } });
    const ranking = f.config.snapshot().value.modelSelector;
    await f.settings.selectModel("scripted", "m24");
    expect(f.settings.chosenModel()).toEqual({ provider: "scripted", id: "m24" });
    expect(f.settings.isAllowed("scripted", "m24")).toBe(true);
    f.settings.selectEffort("scripted", "m24", "high");
    expect(f.preferences.read().thinkingLevel).toBe("high");
    expect(() => f.settings.selectEffort("scripted", "m24", "max")).toThrow();
    await f.settings.update("scripted", { enabled: false });
    await f.settings.refresh();
    expect(f.settings.chosenModel()).toBeUndefined();
    expect(f.preferences.read().modelId).toBe("m24");
    expect(f.row("scripted").enabled).toBe(false);
    await f.settings.update("scripted", { enabled: true, models: { m24: false } });
    expect(f.settings.chosenModel()).toBeUndefined();
    expect(f.settings.isAllowed("scripted", "m24")).toBe(false);
    await f.settings.selectModel("scripted", "m24");
    expect(f.settings.chosenModel()?.id).toBe("m24");
    expect(f.config.snapshot().value.modelSelector).toEqual(ranking);
    expect(modelEnabledByDefault(20, 19)).toBe(true);
    expect(modelEnabledByDefault(21, 5)).toBe(false);
  });

  it("normalizes fresh effort defaults with the real native capability map and persists the chosen pair", async () => {
    const f = await fixture(), faux = scripted("efforts");
    const models = faux.models.map(model => model.id === "m00" ? { ...model,
      thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
    } : model);
    f.settings.setProvider(createProvider({ id: faux.provider.id, name: "Effort fixture", auth: faux.provider.auth, models,
      api: { stream: faux.provider.stream, streamSimple: faux.provider.streamSimple } }));
    await f.settings.refreshMetadata();
    expect(f.settings.defaultThinkingLevel("efforts", "m00")).toBe("low");
    await f.settings.selectModel("efforts", "m00");
    expect(f.preferences.read()).toEqual({ provider: "efforts", modelId: "m00", thinkingLevel: "low" });
    f.settings.selectEffort("efforts", "m00", "high");
    expect(f.settings.defaultThinkingLevel("efforts", "m00")).toBe("high");
    expect(new NativeFileModelPreferences(f.paths.settingsFile).read().thinkingLevel).toBe("high");
    expect(() => f.settings.selectEffort("efforts", "m00", "off")).toThrow("not available");
    expect(f.preferences.read().thinkingLevel).toBe("high");
    await f.settings.selectModel("efforts", "m01");
    expect(f.preferences.read()).toEqual({ provider: "efforts", modelId: "m01", thinkingLevel: "off" });
    expect(f.settings.compatibleThinkingLevel("efforts", "m00", "medium")).toBe("medium");
  });

  it("refuses a model with no supported effort before replacing the selected default", async () => {
    const f = await fixture(), faux = scripted("empty-effort");
    const models = faux.models.map(model => ({ ...model, reasoning: true,
      thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null },
    }));
    f.settings.setProvider(createProvider({ id: faux.provider.id, name: "No effort fixture", auth: faux.provider.auth, models,
      api: { stream: faux.provider.stream, streamSimple: faux.provider.streamSimple } }));
    await f.settings.refreshMetadata();
    const before = f.preferences.read();
    await expect(f.settings.selectModel("empty-effort", "m00")).rejects.toThrow("no supported effort");
    expect(f.preferences.read()).toEqual(before);
  });

  it("forces only explicit catalogue refresh, restores native cache offline, redacts errors and never switches a missing chosen model", async () => {
    let offline = false;
    const f = await fixture({ offline: () => offline, isolateCatalog: true });
    const faux = scripted("catalogue"); let calls = 0, forced = false, fail = false;
    f.settings.setProvider(dynamic("catalogue", async input => {
      calls++; forced = input.force === true;
      if (fail) throw new Error("secret-response-canary");
      return calls === 1 ? faux.models : [faux.models[0]];
    }));
    await f.settings.refresh();
    await f.settings.selectModel("catalogue", "m01");
    const initial = f.preferences.read();
    const result = await f.settings.refreshCatalog("catalogue");
    expect(modelCatalogRefreshResultSchema.parse(result).providers[0]?.status).toBe("refreshed");
    expect(calls).toBe(2); expect(forced).toBe(true);
    expectSnapshotEligibility(f.settings, ["catalogue", "absent"]);
    expect(f.settings.isAllowed("catalogue", "m01")).toBe(false);
    expect(f.settings.chosenModel()).toBeUndefined();
    expect(f.preferences.read()).toEqual(initial);
    fail = true;
    const failed = await f.settings.refreshCatalog("catalogue");
    expect(failed.providers[0]?.status).toBe("failed");
    expect(JSON.stringify(failed)).not.toContain("secret-response-canary");
    expect(f.row("catalogue").models.map(m => m.id)).toContain("m00");
    offline = true;
    const before = calls;
    expect((await f.settings.refreshCatalog("catalogue")).providers[0]?.status).toBe("skipped");
    await f.settings.refresh(); expect(calls).toBe(before);
    expect(f.preferences.read()).toEqual(initial);
  });

  it("restores a cached catalogue on first metadata load without fetching its network source", async () => {
    const f = await fixture({ isolateCatalog: true, offline: () => false });
    const cached = scripted("startup-cache", 2), fresh = scripted("startup-cache", 3);
    await f.modelsStore.write("startup-cache", { models: cached.models });
    const fetchModels = vi.fn(async () => fresh.models);
    f.settings.setProvider(dynamic("startup-cache", fetchModels));
    await f.settings.refreshMetadata();
    expect(fetchModels).not.toHaveBeenCalled();
    const initial = f.host.models.getModels("startup-cache");
    expect(f.row("startup-cache").models.map(model => model.id)).toEqual(["m00", "m01"]);
    await f.settings.refresh({ allowNetwork: false });
    expect(fetchModels).not.toHaveBeenCalled();
    await f.settings.refresh();
    expect(fetchModels).toHaveBeenCalledTimes(1);
    expect(f.host.models.getModels("startup-cache")).not.toBe(initial);
    expect(f.row("startup-cache").models.map(model => model.id)).toEqual(["m00", "m01", "m02"]);
  });

  it("checks a single provider once when choosing or editing it and retains other providers' in-flight metadata", async () => {
    const f = await fixture({ isolateCatalog: true });
    f.settings.setProvider(scripted("target").provider);
    const unrelated = scripted("unrelated");
    let resolveEntered!: () => void;
    const entered = { promise: new Promise<void>((resolve) => { resolveEntered = resolve; }), resolve: resolveEntered };
    let resolveResume!: () => void;
    const resume = { promise: new Promise<void>((resolve) => { resolveResume = resolve; }), resolve: resolveResume };
    const check = vi.fn(async () => {
      entered.resolve();
      await resume.promise;
      return { type: "api_key" as const };
    });
    f.settings.setProvider({ ...unrelated.provider, auth: { apiKey: { name: "Fixture", check, resolve: async () => undefined } } });
    const metadata = f.settings.refreshMetadata("unrelated");
    await entered.promise;
    f.credentials.reads.length = 0;
    try {
      await f.settings.selectModel("target", "m00");
      expect(f.credentials.reads).toEqual(["target"]);
      f.credentials.reads.length = 0;
      await f.settings.update("target", { models: { m01: false } });
      expect(f.credentials.reads).toEqual(["target"]);
      expect(check).toHaveBeenCalledTimes(1);
    } finally { resume.resolve(); await metadata; }
    expect(f.row("unrelated").models.every(model => model.available)).toBe(true);
  });

  it("uses the same credential read for Copilot account status and the account's filtered catalogue", async () => {
    const f = await fixture(), id = "github-copilot";
    const available = f.host.models.getModels(id)[0];
    if (!available) throw new Error("Missing GitHub Copilot catalogue");
    await f.credentials.modify(id, async () => ({
      type: "oauth", access: randomBytes(32).toString("hex"), refresh: randomBytes(32).toString("hex"),
      expires: Date.now() + 60 * 60_000, availableModelIds: [available.id],
    }));
    await f.settings.refreshMetadata(id);
    expect(f.credentials.reads).toEqual([id]);
    const row = f.row(id);
    expect(row).toMatchObject({ configured: true, usesOAuth: true, credentialSource: "OAuth" });
    expect(row.models.filter(model => model.available).map(model => model.id)).toEqual([available.id]);
  });

  it("cancels one bounded catalogue owner and rejects overlapping refresh without losing cached models", async () => {
    const f = await fixture({ timeoutMs: 100, offline: () => false, isolateCatalog: true });
    f.settings.setProvider({ ...scripted("slow").provider, refreshModels: async ({ signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("private-upstream-canary")), { once: true });
    }) });
    await f.settings.refreshMetadata();
    const refresh = f.settings.refreshCatalog("slow");
    await expect(f.settings.refreshCatalog("slow")).rejects.toThrow("already refreshing");
    f.settings.cancelCatalogRefresh();
    const result = await refresh;
    expect(result.aborted).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private-upstream-canary");
    expect(f.row("slow").models).toHaveLength(2);
  });

  it("reads selected Vault metadata without renewing unlock, legacy lookup, export, OAuth fallback or network refresh", async () => {
    const f = await fixture();
    const vault = new CredentialVault({ path: f.paths.vaultFile, onChange: () => { void f.slots.refresh(); } });
    cleanups.push(() => vault.close());
    await vault.setup(randomBytes(32).toString("hex")); f.slots.attach(vault);
    const secret = randomBytes(32).toString("hex");
    const entry = await vault.create({ key: "openai.api_key", value: secret, expectedRevision: (await vault.status()).revision });
    await f.credentials.modify("openai", async () => ({ type: "oauth", access: "legacy-access", refresh: "legacy-refresh", expires: Date.now() + 60_000 }));
    const state = await f.slots.metadata(f.auth.slot("openai"));
    if (state.configRevision === null) throw new Error("Private configuration unavailable");
    await f.settings.update("openai", { privateCredential: { action: "select", context: state.context,
      expectedConfigRevision: state.configRevision, targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })),
      selection: { reference: "{{openai.api_key}}", entryId: entry.id, revision: (await vault.status()).revision },
    } });
    await f.slots.refresh();
    f.credentials.reads.length = 0;
    const expiresAt = (await vault.status()).expiresAt;
    await f.settings.refreshMetadata();
    expect(f.row("openai").configured).toBe(true);
    const nativeModelId = f.row("openai").models[0]?.id;
    if (!nativeModelId) throw new Error("Missing native fixture model");
    expectSnapshotEligibility(f.settings, ["openai", "absent"]);
    expect(f.row("openai").usesOAuth).toBe(false);
    expect(f.row("openai").supportsOAuth).toBe(false);
    await expect(f.settings.update("openai", { oauth: true })).rejects.toThrow("legacy");
    expect((await f.settings.refreshCatalog("openai")).providers[0]?.status).toBe("skipped");
    expect(f.credentials.reads).not.toContain("openai");
    expect((await vault.status()).expiresAt).toBe(expiresAt);
    expect(JSON.stringify(f.settings.snapshot())).not.toContain(secret);
    expect(await readFile(f.paths.configFile, "utf8")).not.toContain(secret);
    await vault.lock(); await f.slots.refresh();
    expectSnapshotEligibility(f.settings, ["openai", "absent"]);
    expect(f.row("openai").configured).toBe(false);
    expect(f.row("openai").models.every(m => !m.available)).toBe(true);
    await expect(f.settings.update("openai", { apiKey: "replacement" })).rejects.toThrow("legacy");
    f.settings.setProvider(openaiProvider());
    await f.settings.refreshMetadata();
    expect(f.row("openai").privateCredential?.status).toBe("unsupported");
    expectSnapshotEligibility(f.settings, ["openai", "absent"]);
    expect(f.settings.isAllowed("openai", nativeModelId)).toBe(false);
    expect(f.row("openai").configured).toBe(false);
    expect(f.credentials.reads).not.toContain("openai");
  });

  it("invalidates native source authority on replacement and A→B→A without promoting a restored native factory", async () => {
    const f = await fixture();
    const original = openaiProvider();
    const a = scripted("openai"), b = scripted("openai");
    f.settings.setProvider(a.provider); f.settings.setProvider(b.provider); f.settings.setProvider(a.provider);
    await f.settings.refreshMetadata();
    expect(f.row("openai").configured).toBe(true);
    expect(() => f.auth.catalog("openai")).toThrow();
    f.settings.setProvider(original);
    expect(() => f.auth.catalog("openai")).toThrow();
    f.settings.deleteProvider("openai");
    expect(f.settings.snapshot().some(p => p.id === "openai")).toBe(false);
  });

  it.each(["anthropic", "openai"])("keeps %s OAuth callbacks private, rejects stale completion and preserves disabled preferences", async id => {
    const f = await fixture(); const faux = scripted(id);
    let choice: string | undefined;
    const provider: Provider = { ...faux.provider, auth: { ...faux.provider.auth, oauth: {
      name: "Synthetic auth boundary", refresh: async credential => credential, toAuth: async () => ({ apiKey: "synthetic" }),
      login: async interaction => {
        choice = await interaction.prompt({ type: "select", message: "Sign in", options: [{ id: id === "anthropic" ? "copy_code" : "browser", label: "Synthetic sign-in choice" }] });
        interaction.notify({ type: "auth_url", url: "https://authorization.example/authorize?state=synthetic" });
        const code = await interaction.prompt({ type: "manual_code", message: "Code", signal: interaction.signal });
        return { type: "oauth", access: code, refresh: "synthetic-refresh", expires: Date.now() + 60_000 };
      },
    } } };
    f.settings.setProvider(provider); await f.settings.refreshMetadata();
    await f.settings.update(id, { enabled: false });
    await f.settings.update(id, { oauth: true });
    await vi.waitFor(() => expect(f.row(id).oauth).toMatchObject({ status: "awaiting_user", acceptsCode: true }));
    expect(choice).toBe(id === "anthropic" ? "copy_code" : "browser");
    const callback = "private-callback-canary";
    f.settings.respondToOAuth(id, callback);
    await vi.waitFor(() => expect(f.row(id).oauth).toBeUndefined());
    expect(f.row(id).enabled).toBe(false);
    expect(f.settings.chosenModel()).toBeUndefined();
    expect(JSON.stringify(f.settings.snapshot())).not.toContain(callback);
    await f.settings.update(id, { oauth: true });
    await vi.waitFor(() => expect(f.row(id).oauth).toMatchObject({ status: "awaiting_user", acceptsCode: true }));
    f.settings.cancelOAuth(id);
    expect(() => f.settings.respondToOAuth(id, "obsolete")).toThrow();
    f.settings.close();
    // Settings is not the auth/Vault lifetime owner.
    expect(f.host.models.getModels(id).length).toBe(2);
  });

  it("uses real native API-key login/logout without selecting a model or exporting the entered key", async () => {
    const f = await fixture();
    const key = randomBytes(32).toString("hex");
    expect(f.row("openai").credentialSource).toBeUndefined();
    f.env.set("OPENAI_API_KEY", randomBytes(32).toString("hex"));
    await f.settings.refreshMetadata("openai");
    expect(f.row("openai")).toMatchObject({ configured: true, credentialSource: "your environment", usesOAuth: false });
    await f.settings.update("openai", { apiKey: key });
    expect(f.row("openai")).toMatchObject({ configured: true, credentialSource: "stored", usesOAuth: false });
    expect(f.settings.chosenModel()).toBeUndefined();
    expect((await f.credentials.read("openai"))?.type).toBe("api_key");
    expect(JSON.stringify(f.settings.snapshot())).not.toContain(key);
    await f.settings.update("openai", { removeCredential: true });
    expect(f.row("openai")).toMatchObject({ configured: true, credentialSource: "your environment", usesOAuth: false });
    expect(await f.credentials.read("openai")).toBeUndefined();
    f.env.delete("OPENAI_API_KEY");
    await f.settings.refreshMetadata("openai");
    expect(f.row("openai").configured).toBe(false);
    expect(f.row("openai").credentialSource).toBeUndefined();
  });

  it.each(["amazon-bedrock", "google-vertex"])("follows %s's real SDK mode prompt after an explicit API-key submission", async (id) => {
    const f = await fixture();
    const key = randomBytes(32).toString("hex");
    const configured = await f.settings.update(id, { apiKey: key });
    expect(configured).toMatchObject({ configured: true, credentialSource: "stored" });
    expect(configured.models.some(model => model.available)).toBe(true);
    expect(JSON.stringify(configured)).not.toContain(key);
    await f.settings.update(id, { removeCredential: true });
    expect(f.row(id).configured).toBe(false);
  });

  it("cancels a browser-only sign-in and dismisses a failed one without removing an existing credential", async () => {
    const f = await fixture({ isolateCatalog: true }), faux = scripted("browser-login");
    let flowSignal: AbortSignal | undefined;
    let fail = false;
    f.settings.setProvider({ ...faux.provider, auth: { ...faux.provider.auth, oauth: {
      name: "Account", refresh: async credential => credential, toAuth: async () => ({}),
      login: async ({ notify, signal }) => {
        if (fail) throw new Error("Unpublished provider details");
        flowSignal = signal;
        notify({ type: "auth_url", url: "https://authorization.example/authorize" });
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
        throw signal.reason;
      },
    } } });
    await f.credentials.modify("browser-login", async () => ({
      type: "oauth", access: randomBytes(32).toString("hex"), refresh: randomBytes(32).toString("hex"), expires: Date.now() + 60_000,
    }));
    await f.settings.update("browser-login", { oauth: true });
    await vi.waitFor(() => expect(f.row("browser-login").oauth).toMatchObject({ status: "awaiting_user", acceptsCode: false }));
    expect(f.settings.cancelOAuth("browser-login").oauth).toBeUndefined();
    expect(flowSignal?.aborted).toBe(true);
    fail = true;
    await f.settings.update("browser-login", { oauth: true });
    await vi.waitFor(() => expect(f.row("browser-login").oauth?.status).toBe("failed"));
    expect(f.settings.cancelOAuth("browser-login")).toMatchObject({ configured: true, usesOAuth: true, credentialSource: "OAuth" });
    expect(f.row("browser-login").oauth).toBeUndefined();
  });

  it("preserves unrelated settings and refuses malformed preferences rather than overwriting", async () => {
    const f = await fixture();
    await writeFile(f.paths.settingsFile, JSON.stringify({ plugin: { untouched: true }, defaultProvider: "lost", defaultModel: "absent" }), { mode: 0o600 });
    f.settings.setProvider(scripted().provider); await f.settings.refreshMetadata();
    expect(f.settings.chosenModel()).toBeUndefined();
    await f.settings.selectModel("scripted", "m00");
    expect(JSON.parse(await readFile(f.paths.settingsFile, "utf8")).plugin).toEqual({ untouched: true });
    await writeFile(f.paths.settingsFile, "{broken");
    expect(() => f.preferences.save({ provider: "scripted", modelId: "m00" })).toThrow("Repair");
    expect(await readFile(f.paths.settingsFile, "utf8")).toBe("{broken");
  });
});
