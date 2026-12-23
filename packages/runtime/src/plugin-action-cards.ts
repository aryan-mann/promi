import type { NativeJson, NativePluginHost } from "./plugin-contract.js";

export interface PluginActionCard {
  readonly name: string;
  readonly title: string;
  readonly description?: string;
  readonly buttonLabel: string;
  /** Validate the proposal and return an exact, human-readable description of its effect. */
  describe(input: NativeJson): string;
  /** Called only after the human starts this exact proposal. No model tool authority is carried. */
  run(context: Readonly<{ input: NativeJson; chatId: string; signal: AbortSignal; assertCurrent(): void }>): Promise<"completed" | "cancelled">;
}

const entered = new WeakSet<NativePluginHost>();
const factoryHosts = new WeakSet<NativePluginHost>();
const registrations = new WeakMap<NativePluginHost, ReadonlyMap<string, PluginActionCard>>();

export async function withPluginActionCardRegistration<T>(host: NativePluginHost, factory: () => T | Promise<T>): Promise<T> {
  if (entered.has(host)) throw new Error("Action card factory already entered");
  entered.add(host);
  factoryHosts.add(host);
  try { return await factory(); } finally { factoryHosts.delete(host); }
}

export function registerPluginActionCards(host: NativePluginHost, actions: readonly PluginActionCard[]): void {
  if (!factoryHosts.has(host) || registrations.has(host)) throw new Error("Action cards must register once in their exact plugin factory");
  host.settings();
  if (!Array.isArray(actions) || actions.length === 0 || actions.length > 16) throw new Error("Invalid action card registrations");
  const map = new Map<string, PluginActionCard>();
  for (const action of actions) {
    const { name, title, description, buttonLabel, describe, run } = action;
    if (typeof name !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/u.test(name) || map.has(name)
      || typeof title !== "string" || !title.trim() || title.length > 150
      || (description !== undefined && (typeof description !== "string" || description.length > 400))
      || typeof buttonLabel !== "string" || !buttonLabel.trim() || buttonLabel.length > 80
      || typeof describe !== "function" || typeof run !== "function") throw new Error("Invalid action card registration");
    map.set(name, Object.freeze({ name, title, buttonLabel, describe, run, ...(description ? { description } : {}) }));
  }
  host.onDispose(() => { registrations.delete(host); });
  registrations.set(host, map);
}

export function pluginActionCard(host: NativePluginHost, name: string): PluginActionCard | undefined {
  host.settings();
  return registrations.get(host)?.get(name);
}
