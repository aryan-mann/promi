import type { NativePluginHost } from "./plugin-contract.js";

/** What a tool model filter sees about the chat's model. No credentials or headers. */
export interface NativeToolModel {
  readonly provider: string;
  readonly api: string;
  readonly id: string;
  readonly baseUrl: string;
}
/** Return false to hide the tool from chats using this model. Must be fast and synchronous. */
export type NativeToolModelFilter = (model: NativeToolModel) => boolean;

const entered = new WeakSet<NativePluginHost>();
const factoryHosts = new WeakSet<NativePluginHost>();
const registrations = new WeakMap<NativePluginHost, ReadonlyMap<string, NativeToolModelFilter>>();

/** Host-only: wraps the plugin factory so it can register filters once. */
export async function withToolModelFilterRegistration<T>(host: NativePluginHost, factory: () => T | Promise<T>): Promise<T> {
  if (entered.has(host)) throw new Error("Tool model filter factory already entered");
  entered.add(host);
  factoryHosts.add(host);
  try { return await factory(); } finally { factoryHosts.delete(host); }
}

/**
 * Limit some of this plugin's tools to the models they work with, for example a tool that relies
 * on a provider's built-in URL reading. Call once, inside the plugin factory. A tool without a
 * filter is offered with every model. A filter that throws counts as "not available".
 */
export function registerToolModelFilters(host: NativePluginHost, filters: Readonly<Record<string, NativeToolModelFilter>>): void {
  if (!factoryHosts.has(host) || registrations.has(host)) throw new Error("Tool model filters must register once in their exact plugin factory");
  host.settings();
  const entries = Object.entries(filters ?? {});
  if (entries.length === 0 || entries.length > 64) throw new Error("Invalid tool model filters");
  const map = new Map<string, NativeToolModelFilter>();
  for (const [name, filter] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(name) || typeof filter !== "function") throw new Error("Invalid tool model filter");
    map.set(name, filter);
  }
  host.onDispose(() => { registrations.delete(host); });
  registrations.set(host, map);
}

/** Host-only: the filters this plugin source registered, by tool name. */
export function nativeToolModelFilters(host: NativePluginHost): ReadonlyMap<string, NativeToolModelFilter> {
  return registrations.get(host) ?? new Map();
}
