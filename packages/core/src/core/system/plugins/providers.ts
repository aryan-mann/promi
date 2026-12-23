import { chatModelDefaults } from "../../models/chat-defaults.js";
import {
  isModelType, lazyStream, nativeConfiguredChatApi, parseNativeStoredModel,
  type AnyModel, type Api, type ApiKeyAuth, type ClassifierApi, type ClassifierModel, type ImageApi, type ImageModel, type Model, type Provider, type ProviderStreams,
} from "@promi/runtime/models";
import { nativePluginProviders, subscribeNativePluginProviders, type NativeProviderConfig, type NativeProviderModelConfig, type NativePluginSource } from "@promi/runtime/plugins";
import type { PrivateCredentialResolver } from "../../models/storage.js";
import type { NativeModelSettings } from "../../models/settings.js";
import type { NativePluginManager } from "./manager.js";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

function endpoint(id: string, value: string): string {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash) throw new Error(`Provider ${id}: invalid baseUrl`);
  return value;
}

interface State { readonly config: NativeProviderConfig; models: readonly AnyModel[]; dropped: readonly string[] }

/** A plugin provider whose configuration can be swapped in place, so a plugin re-registering
 * the same provider (for example after background discovery) never cancels a running request. */
export interface NativePluginProviderHandle {
  readonly provider: Provider;
  update(config: NativeProviderConfig): void;
  owns(config: NativeProviderConfig): boolean;
  readonly dropped: readonly string[];
}

/**
 * Build a pi-ai provider from a Pi coding-agent style `registerProvider()` configuration.
 * Models whose API has neither the plugin's own `streamSimple` nor a native adapter, and
 * classifier or image models without an implementation, are dropped and reported.
 */
export function composeNativePluginProvider(id: string, initial: NativeProviderConfig, resolver: PrivateCredentialResolver,
  env: Readonly<NodeJS.ProcessEnv> = process.env): NativePluginProviderHandle {
  const nativeApis = new Map<string, ProviderStreams | undefined>();
  const nativeApi = (api: string): ProviderStreams | undefined => {
    if (!nativeApis.has(api)) { try { nativeApis.set(api, nativeConfiguredChatApi(api)); } catch { nativeApis.set(api, undefined); } }
    return nativeApis.get(api);
  };
  const custom = (config: NativeProviderConfig, api: string) => config.streamSimple !== undefined && api === config.api;

  function parse(config: NativeProviderConfig, definitions: readonly NativeProviderModelConfig[]): { models: AnyModel[]; dropped: string[] } {
    const models: AnyModel[] = [], dropped: string[] = [], seen = new Set<string>();
    const providerUrl = config.baseUrl === undefined ? undefined : endpoint(id, config.baseUrl);
    for (const definition of definitions) {
      if (!definition || typeof definition !== "object" || typeof definition.id !== "string" || !definition.id) throw new Error(`Provider ${id}: every model needs an id`);
      const type = definition.type ?? "chat";
      const key = `${type}:${definition.id}`;
      if (seen.has(key)) throw new Error(`Provider ${id}: duplicate ${type} model ${definition.id}`);
      seen.add(key);
      const api = definition.api ?? (type === "chat" ? config.api : undefined);
      const baseUrl = definition.baseUrl === undefined ? providerUrl : endpoint(id, definition.baseUrl);
      if (!api) throw new Error(`Provider ${id}, model ${definition.id}: no "api" specified`);
      if (!baseUrl) throw new Error(`Provider ${id}: "baseUrl" is required when defining models`);
      if (type === "chat" && !custom(config, api) && !nativeApi(api)) { dropped.push(`${definition.id} (no adapter for ${api})`); continue; }
      if (type === "classifier" && !config.classifiers?.[api as ClassifierApi]) { dropped.push(`${definition.id} (no classifier for ${api})`); continue; }
      if (type === "image" && !config.images?.[api as ImageApi]) { dropped.push(`${definition.id} (no image generator for ${api})`); continue; }
      // Like Pi's coding agent, model-level headers are not applied to plugin models.
      const { headers: _headers, ...rest } = definition;
      const defaults = type === "chat" ? chatModelDefaults()
        : type === "classifier" ? { input: ["text"], contextWindow: 128_000 } : { input: ["text"], output: ["image"] };
      models.push(parseNativeStoredModel({ ...defaults, cost: ZERO_COST, name: definition.id, ...rest, provider: id, api, baseUrl }));
    }
    return { models, dropped };
  }
  const build = (config: NativeProviderConfig): State => ({ config, ...parse(config, config.models ?? []) });
  let state = build(initial);

  const resolveKey = async (raw: string, signal: AbortSignal): Promise<string> => {
    // Pi's convention: a bare environment variable name means that variable's value.
    if (ENV_NAME.test(raw) && env[raw]) return env[raw]!;
    return resolver.resolve(raw, {}, signal);
  };
  const apiKey: ApiKeyAuth = {
    name: "API key",
    check: async input => input.credential?.key ? { type: "api_key", source: "stored credential" }
      : state.config.apiKey !== undefined ? { type: "api_key", source: "plugin" } : undefined,
    resolve: async input => {
      const { apiKey, headers: extra, authHeader } = state.config;
      const raw = input.credential?.key ? undefined : apiKey;
      if (!input.credential?.key && raw === undefined) return undefined;
      const headers = { ...extra };
      const key = input.credential?.key ?? await resolveKey(raw!, input.signal);
      if (authHeader) headers.Authorization = `Bearer ${key}`;
      return { auth: { apiKey: key, ...(Object.keys(headers).length ? { headers } : {}) }, source: input.credential?.key ? "stored credential" : "plugin" };
    },
  };
  const streams = (config: NativeProviderConfig, model: Model<Api>): ProviderStreams => {
    if (custom(config, model.api)) {
      const run = config.streamSimple!;
      return { stream: (m, context, options) => run(m as Model<Api>, context, options), streamSimple: (m, context, options) => run(m as Model<Api>, context, options) };
    }
    const native = nativeApi(model.api);
    if (!native) throw new Error(`Provider ${id} has no API implementation for "${model.api}"`);
    return native;
  };
  const provider: Provider = {
    id,
    get name() { return state.config.name ?? id; },
    get baseUrl() { return state.config.baseUrl; },
    auth: { apiKey },
    getModels: () => state.models.filter((model): model is Model<Api> => isModelType(model, "chat")),
    getAllModels: () => state.models,
    // Plugin code may throw synchronously; lazyStream turns every failure into a stream error.
    stream(model, context, options) {
      const { config } = state;
      return lazyStream(model, async () => streams(config, model).stream(model, context, options), undefined, options?.signal);
    },
    streamSimple(model, context, options) {
      const { config } = state;
      return lazyStream(model, async () => streams(config, model).streamSimple(model, context, options), undefined, options?.signal);
    },
    refreshModels: async context => {
      if (context.allowNetwork === false) return;
      const config = state.config;
      if (!config.refreshModels) return;
      const definitions = await config.refreshModels(context);
      if (context.signal.aborted || state.config !== config) return;
      if (!Array.isArray(definitions)) throw new Error(`Provider ${id}: refreshModels must return a model list`);
      const next = { config, ...parse(config, definitions) };
      await context.publish({ update: () => { if (state.config === config) state = next; } });
    },
    classify: async (model: ClassifierModel<ClassifierApi>, context, options) => {
      const implementation = state.config.classifiers?.[model.api];
      if (!implementation) throw new Error(`Provider ${id} has no classifier implementation for "${model.api}"`);
      return implementation.classify(model, context, options);
    },
    generateImages: async (model: ImageModel<ImageApi>, context, options) => {
      const implementation = state.config.images?.[model.api];
      if (!implementation) throw new Error(`Provider ${id} has no image implementation for "${model.api}"`);
      return implementation.generateImages(model, context, options);
    },
  };
  return {
    provider,
    get dropped() { return state.dropped; },
    owns: config => state.config === config,
    update(config) { state = build(config); },
  };
}

interface Owned { readonly source: NativePluginSource; readonly handle: NativePluginProviderHandle }

/**
 * Keeps the model catalogue in step with the providers enabled native plugins register.
 * A native plugin's provider id must be declared in its manifest (`com.promi.native.providers`);
 * a Pi package plugin can't declare its ids, so any unclaimed id is accepted from it. No plugin may
 * replace a built-in, `models.json` or other plugin's provider.
 */
export function bindNativePluginProviders(o: {
  plugins(): NativePluginManager | undefined;
  settings: NativeModelSettings;
  resolver: PrivateCredentialResolver;
  onDiagnostic(message: string): void;
}): { close(): void; sync(): void } {
  const owned = new Map<string, Owned>();
  const reported = new Set<string>();
  let closed = false, queued = false;
  const report = (message: string) => { if (reported.has(message)) return; reported.add(message); o.onDiagnostic(message); };
  const refresh = (ids: readonly string[]) => {
    if (!ids.length) return;
    void o.settings.refreshProviders(ids).catch(() => { if (!closed) report(`Plugin model providers ${ids.join(", ")} could not refresh their model lists; kept the registered lists.`); });
  };
  function sync(): void {
    queued = false;
    const manager = o.plugins();
    if (closed || !manager) return;
    const desired = new Map<string, { pluginId: string; source: NativePluginSource; config: NativeProviderConfig }>();
    for (const { source } of manager.nativePublications()) {
      const pluginId = source.plugin;
      const allowed = manager.declaredProviders(pluginId), declared = new Set(allowed === "any" ? [] : allowed);
      for (const [id, config] of nativePluginProviders(source)) {
        if (allowed !== "any" && !declared.has(id)) { report(`${pluginId}: provider ${id} isn't listed in its manifest's com.promi.native.providers, so it wasn't added.`); continue; }
        const other = desired.get(id);
        if (other) { report(`${pluginId}: provider ${id} is already registered by ${other.pluginId}, so it wasn't added.`); continue; }
        const owner = o.settings.providerOwner(id);
        if (owner && !owned.has(id)) { report(`${pluginId}: provider ${id} already exists${owner.pluginId ? ` (from ${owner.pluginId})` : " (built in or in models.json)"}, so it wasn't added.`); continue; }
        desired.set(id, { pluginId, source, config });
      }
    }
    const added: string[] = [], changed: string[] = [];
    for (const [id, entry] of owned) {
      const next = desired.get(id);
      if (next && next.source === entry.source) continue;
      owned.delete(id);
      try { o.settings.deleteProvider(id); } catch { /* Closed settings during shutdown. */ }
    }
    for (const [id, next] of desired) {
      const current = owned.get(id);
      try {
        if (current?.handle.owns(next.config)) continue;
        const handle = current?.handle ?? composeNativePluginProvider(id, next.config, o.resolver);
        if (current) {
          handle.update(next.config);
          changed.push(id);
        } else {
          o.settings.setProvider(handle.provider, { pluginId: next.pluginId });
          owned.set(id, { source: next.source, handle });
          added.push(id);
        }
        const { dropped } = handle;
        if (dropped.length) report(`${next.pluginId}: provider ${id} skipped ${dropped.length} model(s): ${dropped.slice(0, 5).join(", ")}${dropped.length > 5 ? ", …" : ""}`);
      } catch (error) {
        report(`${next.pluginId}: provider ${id} couldn't be added: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
      }
    }
    refresh(added);
    if (changed.length) void Promise.all(changed.map(id => o.settings.refreshMetadata(id))).catch(() => {});
  }
  const schedule = () => { if (closed || queued) return; queued = true; queueMicrotask(sync); };
  const unsubscribeProviders = subscribeNativePluginProviders(schedule);
  let unsubscribePlugins: (() => void) | undefined;
  return {
    sync() {
      if (!unsubscribePlugins) { const manager = o.plugins(); if (manager) unsubscribePlugins = manager.subscribe(schedule); }
      schedule();
    },
    close() {
      closed = true; unsubscribeProviders(); unsubscribePlugins?.();
      owned.clear();
    },
  };
}
