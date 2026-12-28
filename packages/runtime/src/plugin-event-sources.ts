import type { NativePluginHost } from "./plugin-contract.js";

/** A passive, stateless reader. Promi owns scheduling and one durable cursor per subscription. */
export interface NativeEventSource {
  /** Local name; Promi publishes it as <plugin>.<name>. */
  readonly name: string;
  readonly description: string;
  readonly intervalMs: number;
  /** Requires the plugin's existing Vault grant. Never request credentials in a poll. */
  readonly keyed: boolean;
  /** Pure, synchronous check of untrusted parameters. Return false for malformed input. */
  readonly validate: (params: unknown) => boolean;
  /** A null cursor establishes the baseline only. Return subsequent events oldest first. */
  readonly poll: (context: {
    params: unknown;
    cursor: string | null;
    signal: AbortSignal;
    /** GET a relative path below credentialEndpoint during this poll only. */
    getJSON: (path: string) => Promise<unknown>;
  }) => Promise<{ cursor: string; events: { id: string; event: unknown }[] }>;
}

const entered = new WeakSet<NativePluginHost>();
const factoryHosts = new WeakSet<NativePluginHost>();
const registrations = new WeakMap<NativePluginHost, readonly NativeEventSource[]>();

/** Manager only. A factory cannot reopen registration after returning, even on the original host. */
export async function withNativePluginEventSourceRegistration<T>(host: NativePluginHost, factory: () => T | Promise<T>): Promise<T> {
  if (entered.has(host)) throw new Error("Native event source factory already entered");
  entered.add(host);
  factoryHosts.add(host);
  try { return await factory(); } finally { factoryHosts.delete(host); }
}

/** Register this plugin's readers once inside its approved native factory. */
export function registerNativePluginEventSources(host: NativePluginHost, sources: readonly NativeEventSource[]): void {
  if (!factoryHosts.has(host) || registrations.has(host)) throw new Error("Register event sources once in the active plugin factory");
  host.settings();
  if (!Array.isArray(sources) || !sources.length || sources.length > 64) throw new Error("Expected 1–64 native event sources");
  const names = new Set<string>();
  const copy: NativeEventSource[] = [];
  for (const source of sources) {
    const { name, description, intervalMs, keyed, validate, poll } = source;
    if (typeof name !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/u.test(name) || names.has(name) ||
        typeof description !== "string" || !description.trim() || description.length > 1024 ||
        !Number.isInteger(intervalMs) || intervalMs < 5_000 || intervalMs > 3_600_000 ||
        typeof keyed !== "boolean" || typeof validate !== "function" || typeof poll !== "function") {
      throw new Error("Invalid native event source registration");
    }
    names.add(name);
    copy.push(Object.freeze({ name, description, intervalMs, keyed, validate, poll }));
  }
  host.onDispose(() => { registrations.delete(host); });
  registrations.set(host, Object.freeze(copy));
}

/** Manager lookup by the exact installed host, not by a plugin-supplied id. */
export function nativePluginEventSources(host: NativePluginHost): readonly NativeEventSource[] {
  return registrations.get(host) ?? [];
}
