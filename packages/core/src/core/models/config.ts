import { chatModelDefaults } from "./chat-defaults.js";
import {
  createProvider, isModelType, nativeConfiguredChatApi, nativeConfiguredRadiusProvider, parseNativeStoredModel,
  type AnyModel, type Api, type AuthResult, type Model, type Provider, type ProviderAuth,
} from "@promi/runtime/models";
import { isOfflineMigrationCredentialData, type NativeModelStorage, type PrivateCredentialResolver } from "./storage.js";

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const error = () => new Error("Model provider configuration is invalid or needs an unsupported native adapter. No configured providers were adopted.");
const modelFields = new Set(["name", "reasoning", "thinkingLevelMap", "input", "inputLimits", "cost", "promptCache", "contextWindow", "maxTokens", "samplingParams", "samplingParamsByThinkingLevel", "headers", "compat"]);
function keys(value: Record<string, unknown>, allowed: ReadonlySet<string>): void { if (Object.keys(value).some(key => !allowed.has(key))) throw error(); }
function text(value: unknown): string | undefined { if (value === undefined) return undefined; if (typeof value !== "string" || !value || value.length > 16_384) throw error(); return value; }
function headers(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!object(value) || Object.keys(value).length > 100) throw error();
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    // Literal headers only in this adapter slice. Never send !command/$template literally.
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(key) || typeof item !== "string" || /[\r\n\u0000$]/u.test(item) || item.startsWith("!")) throw error();
    result[key] = item;
  }
  return result;
}
function merge(base: unknown, patch: unknown): unknown {
  if (!object(base) || !object(patch)) return patch;
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(patch)])].map(key => {
    if (["__proto__", "constructor", "prototype"].includes(key)) throw error();
    return [key, Object.hasOwn(patch, key) ? merge(base[key], patch[key]) : base[key]];
  }));
}
/** JSONC comments only, preserving strings and line breaks. Trailing commas are deliberately refused. */
function jsonc(source: string): unknown {
  let result = "", string = false, escaped = false;
  for (let i = source.charCodeAt(0) === 0xfeff ? 1 : 0; i < source.length; i++) {
    const ch = source[i]!, next = source[i + 1];
    if (string) {
      result += ch;
      if (escaped) escaped = false; else if (ch === "\\") escaped = true; else if (ch === '"') string = false;
    } else if (ch === '"') { string = true; result += ch; }
    else if (ch === "/" && next === "/") {
      result += " "; i += 2; while (i < source.length && source[i] !== "\n") i++; result += "\n";
    } else if (ch === "/" && next === "*") {
      result += " "; i += 2; while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) { if (source[i] === "\n") result += "\n"; i++; }
      if (i >= source.length) throw error(); i++;
    } else result += ch;
  }
  return JSON.parse(result);
}
function endpoint(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash || url.search) throw error();
  // HTTP remains an explicit local-compatible endpoint choice, not private Vault authority.
  return value;
}
function changedModel(base: AnyModel, patch: Record<string, unknown>): AnyModel {
  keys(patch, modelFields);
  if (patch.headers !== undefined) headers(patch.headers);
  return parseNativeStoredModel(merge(base, patch));
}
function authFor(base: Provider | undefined, rawKey: string | undefined, rawHeaders: Record<string, string> | undefined, resolver: PrivateCredentialResolver): ProviderAuth {
  const inherited = base?.auth.apiKey;
  const oauth = base?.auth.oauth;
  const combine = (result: AuthResult | undefined): AuthResult | undefined => result && ({ ...result, auth: { ...result.auth, ...(rawHeaders ? { headers: { ...result.auth.headers, ...rawHeaders } } : {}) } });
  const apiKey: ProviderAuth["apiKey"] = (inherited || rawKey !== undefined || !oauth) ? {
      name: inherited?.name ?? "API key",
      login: inherited?.login ?? (async interaction => ({ type: "api_key" as const, key: await interaction.prompt({ type: "secret", message: "Enter API key" }) })),
      check: async input => {
        if (input.credential) {
          if (inherited?.check) return inherited.check(input);
          return input.credential.key ? { type: "api_key" as const, source: "stored credential" } : undefined;
        }
        // Passive command presence check: no key command is run here.
        if (rawKey !== undefined) return { type: "api_key" as const, source: "configured credential" };
        return inherited?.check ? inherited.check(input) : inherited?.resolve(input).then(result => result ? { type: "api_key" as const } : undefined);
      },
      resolve: async input => {
        if (input.credential) return combine(inherited ? await inherited.resolve(input) : input.credential.key ? { auth: { apiKey: input.credential.key }, env: input.credential.env, source: "stored credential" } : undefined);
        if (rawKey !== undefined) {
          // Host resolver owns environment/commands, never the model's task environment.
          const key = await resolver.resolve(rawKey, {}, input.signal);
          return combine(inherited ? await inherited.resolve({ ...input, credential: { type: "api_key", key } }) : { auth: { apiKey: key }, source: "configured credential" });
        }
        return combine(await inherited?.resolve(input));
      },
    } : undefined;
  const oauthAuth: ProviderAuth["oauth"] = oauth ? { ...oauth, toAuth: async credential => {
    const result = await oauth.toAuth(credential);
    return { ...result, ...(rawHeaders ? { headers: { ...result.headers, ...rawHeaders } } : {}) };
  } } : undefined;
  return { ...(apiKey ? { apiKey } : {}), ...(oauthAuth ? { oauth: oauthAuth } : {}) }; 
}

/** Host-private DATA loader. No credential reads, command execution, registration, auth, network or file writes.
 * `bases` MUST be actual standalone provider factories, NOT host.models.getProvider() facade callbacks.
 * The caller adopts the entire validated result through source-invalidating registration callbacks.
 */
export function loadNativeConfiguredProviders(input: {
  storage: Pick<NativeModelStorage, "readModelConfiguration">;
  bases: readonly Provider[];
  resolver: PrivateCredentialResolver;
  /** Migration is DATA-only; ordinary explicit native configuration retains command support. */
  credentialPolicy?: "offline-migration-data-only";
}): readonly Provider[] {
  try {
    const source = input.storage.readModelConfiguration(); if (source === undefined) return [];
    const root = jsonc(source);
    if (!object(root)) throw error(); keys(root, new Set(["$schema", "providers"]));
    if ((root.$schema !== undefined && typeof root.$schema !== "string") || !object(root.providers) || Object.keys(root.providers).length > 500) throw error();
    const result: Provider[] = [];
    for (const [id, config] of Object.entries(root.providers)) {
      if (!id || id.length > 240 || ["__proto__", "constructor", "prototype"].includes(id) || !object(config)) throw error();
      keys(config, new Set(["name", "baseUrl", "apiKey", "api", "headers", "models", "modelOverrides", "oauth", "compat", "authHeader"]));
      const name = text(config.name), baseUrl = endpoint(text(config.baseUrl)), rawKey = text(config.apiKey), api = text(config.api);
      if (input.credentialPolicy === "offline-migration-data-only" && rawKey !== undefined && !isOfflineMigrationCredentialData(rawKey)) throw error();
      const rawHeaders = headers(config.headers);
      if (config.authHeader !== undefined && config.authHeader !== false) throw error(); // explicit Bearer shaping not implemented
      if (config.oauth !== undefined) {
        // Actual native Radius owns its gateway catalogue/OAuth lifecycle. Never emulate it.
        if (config.oauth !== "radius" || !baseUrl || Object.keys(config).some(key => !["name", "baseUrl", "oauth"].includes(key))) throw error();
        result.push(nativeConfiguredRadiusProvider({ id, ...(name ? { name } : {}), gateway: baseUrl })); continue;
      }
      const base = input.bases.find(provider => provider.id === id);
      if (config.models !== undefined && (!Array.isArray(config.models) || config.models.length > 10_000)) throw error();
      if (config.modelOverrides !== undefined && !object(config.modelOverrides)) throw error();
      if (config.compat !== undefined && !object(config.compat)) throw error();
      if (!base && (!baseUrl || !api || !Array.isArray(config.models) || !config.models.length)) throw error();
      const definitions = Array.isArray(config.models) ? config.models : [];
      const overrides = object(config.modelOverrides) ? config.modelOverrides : {};
      const getAllModels = (): readonly AnyModel[] => {
        let models = [...(base?.getAllModels?.() ?? base?.getModels() ?? [])].map(model => {
          const changed = baseUrl ? { ...model, baseUrl } : model;
          if (config.compat !== undefined && isModelType(changed, "chat")) return changedModel(changed, { compat: config.compat });
          if (config.compat !== undefined && !isModelType(changed, "chat")) throw error();
          return parseNativeStoredModel(changed);
        });
        const ids = new Set<string>();
        for (const definition of definitions) {
          if (!object(definition) || typeof definition.id !== "string" || !definition.id || ids.has(definition.id)) throw error();
          ids.add(definition.id); keys(definition, new Set(["id", "api", "baseUrl", ...modelFields]));
          const defaults = models.find(model => isModelType(model, "chat") && model.id === definition.id) ?? models.find(model => isModelType(model, "chat"));
          const modelApi = text(definition.api) ?? api ?? defaults?.api;
          const modelUrl = endpoint(text(definition.baseUrl)) ?? baseUrl ?? defaults?.baseUrl;
          if (!modelApi || !modelUrl) throw error();
          if (definition.headers !== undefined) headers(definition.headers);
          const compat = definition.compat === undefined ? config.compat : merge(config.compat, definition.compat);
          const model = parseNativeStoredModel({ id: definition.id, name: definition.name ?? definition.id,
            provider: id, ...chatModelDefaults(),
            ...definition, ...(compat !== undefined ? { compat } : {}),
            // Resolved routing is explicit product config, not a representative schema value.
            api: modelApi, baseUrl: modelUrl,
          });
          const index = models.findIndex(m => isModelType(m, "chat") && m.id === model.id);
          if (index === -1) models.push(model); else models[index] = model;
        }
        models = models.map(model => {
          const override = overrides[model.id];
          if (override === undefined || !isModelType(model, "chat")) return model;
          if (!object(override)) throw error(); return changedModel(model, override);
        });
        return models;
      };
      const all = getAllModels(), chats = all.filter(model => isModelType(model, "chat"));
      const apis: Partial<Record<Api, ReturnType<typeof nativeConfiguredChatApi>>> = {};
      for (const model of chats) {
        // A genuine base factory can retain its own specialized stream implementation.
        if (base?.getModels().some(entry => entry.api === model.api)) apis[model.api] = { stream: base.stream, streamSimple: base.streamSimple };
        else apis[model.api] = nativeConfiguredChatApi(model.api);
      }
      if (!chats.length) throw error();
      const provider = createProvider({ id, name: name ?? base?.name ?? id, ...(baseUrl ? { baseUrl } : {}), auth: authFor(base, rawKey, rawHeaders, input.resolver), models: chats, api: apis });
      result.push({ ...base, ...provider,
        getModels: () => getAllModels().filter((model): model is Model<Api> => isModelType(model, "chat")), getAllModels,
        ...(base?.refreshModels ? { refreshModels: context => base.refreshModels!(context) } : {}),
      });
    }
    return result;
  } catch { throw error(); }
}
