import type {
  Api, AssistantMessageEventStream, ClassifierApi, ImageApi, Model, ProviderClassifier, ProviderImages,
  RefreshModelsContext, SimpleStreamOptions, TranscriptContext,
} from "@earendil-works/pi-ai";
import type { NativePluginHost, NativePluginSource } from "./plugin-contract.js";

/**
 * One model in a plugin provider. The same shape as a Pi coding-agent `pi.registerProvider()` model:
 * chat models by default, or `type: "classifier"` / `type: "image"`. The host validates every field.
 */
export type NativeProviderModelConfig = { readonly id: string; readonly name?: string; readonly type?: "chat" | "classifier" | "image"; readonly api?: string; readonly baseUrl?: string }
  & Readonly<Record<string, unknown>>;

/**
 * A plugin model provider, in the Pi coding agent's `ProviderConfigInput` shape so existing
 * `pi.registerProvider(name, config)` code can be reused. Promi turns it into a pi-ai provider.
 *
 * - `apiKey` is a literal value, an environment variable name (Pi's convention), or a `$VAR` /
 *   `${VAR}` template. `!command` values are refused.
 * - `streamSimple` streams models whose `api` equals the provider's `api`. Other chat models use
 *   Promi's native OpenAI, Anthropic and Mistral adapters.
 * - `refreshModels` returns the complete new model list, replacing `models` until the next refresh.
 * - OAuth sign-in is not supported yet.
 */
export interface NativeProviderConfig {
  readonly name?: string;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly api?: Api;
  readonly headers?: Readonly<Record<string, string>>;
  readonly authHeader?: boolean;
  readonly streamSimple?: (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => AssistantMessageEventStream;
  readonly images?: Partial<Record<ImageApi, ProviderImages>>;
  readonly classifiers?: Partial<Record<ClassifierApi, ProviderClassifier>>;
  readonly models?: readonly NativeProviderModelConfig[];
  refreshModels?(context: RefreshModelsContext): Promise<readonly NativeProviderModelConfig[]>;
  readonly oauth?: never;
}
export interface NativePluginProviderRegistrar {
  /** Add or replace provider `id`. The id must be listed in the manifest's `com.promi.native.providers`. */
  register(id: string, config: NativeProviderConfig): void;
  unregister(id: string): void;
}

interface Registration { readonly providers: Map<string, NativeProviderConfig>; live: boolean }
const registrations = new WeakMap<NativePluginSource, Registration>();
const listeners = new Set<() => void>();
const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const MAX_PROVIDERS = 32;
function changed(): void { for (const listener of [...listeners]) { try { listener(); } catch { /* Listener failures are the host's own diagnostics. */ } } }

function check(id: string, config: NativeProviderConfig): NativeProviderConfig {
  if (typeof id !== "string" || !PROVIDER_ID.test(id)) throw new Error("Invalid native provider id");
  if (!config || typeof config !== "object") throw new Error(`Provider ${id}: configuration must be an object`);
  if (config.oauth !== undefined) throw new Error(`Provider ${id}: OAuth sign-in is not supported for plugin providers yet`);
  if (config.streamSimple !== undefined && (typeof config.streamSimple !== "function" || typeof config.api !== "string")) throw new Error(`Provider ${id}: "api" is required when registering streamSimple`);
  if (config.refreshModels !== undefined && typeof config.refreshModels !== "function") throw new Error(`Provider ${id}: refreshModels must be a function`);
  if (config.models !== undefined && (!Array.isArray(config.models) || config.models.length > 10_000)) throw new Error(`Provider ${id}: models must be an array of at most 10000 entries`);
  if (typeof config.apiKey === "string" && config.apiKey.startsWith("!")) throw new Error(`Provider ${id}: command API keys are not supported for plugin providers`);
  // Keep the caller's object: functions and closures belong to the plugin, data is validated by the host.
  return config;
}

/**
 * Call once in an approved native factory, then register providers at any time until the plugin
 * unloads, including after background model discovery. Unloading removes every provider it added.
 * Trusted Node code: a provider sees the conversations sent to its models.
 */
export function registerNativePluginProviders(host: NativePluginHost): NativePluginProviderRegistrar {
  host.settings();
  if (registrations.has(host.source)) throw new Error("Native provider registration already owned for this source");
  const record: Registration = { providers: new Map(), live: true };
  registrations.set(host.source, record);
  try {
    host.onDispose(() => {
      record.live = false;
      if (registrations.get(host.source) === record) registrations.delete(host.source);
      if (record.providers.size) { record.providers.clear(); changed(); }
    });
  } catch (error) { record.live = false; registrations.delete(host.source); throw error; }
  const assertLive = () => { if (!record.live || registrations.get(host.source) !== record) throw new Error("Native provider source retired"); };
  return Object.freeze({
    register(id: string, config: NativeProviderConfig) {
      assertLive();
      const checked = check(id, config);
      if (!record.providers.has(id) && record.providers.size >= MAX_PROVIDERS) throw new Error(`A plugin can register at most ${MAX_PROVIDERS} providers`);
      record.providers.set(id, checked); changed();
    },
    unregister(id: string) { assertLive(); if (record.providers.delete(id)) changed(); },
  });
}

/** Host lookup only: the current providers of this exact source incarnation. */
export function nativePluginProviders(source: NativePluginSource): ReadonlyMap<string, NativeProviderConfig> {
  const record = registrations.get(source);
  return record?.live ? new Map(record.providers) : new Map();
}
/** Host only: called after any plugin provider is added, replaced or removed. */
export function subscribeNativePluginProviders(listener: () => void): () => void {
  listeners.add(listener); return () => { listeners.delete(listener); };
}
