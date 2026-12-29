import type { NativeJson, NativePluginHost } from "./plugin-contract.js";

export interface NativePluginChannelContext {
  readonly args: NativeJson;
  readonly chatId: string;
  /** Only a linked chat receives its provider-owned binding. Never derived from page args. */
  readonly reference?: string;
  readonly signal: AbortSignal;
  send(bytes: Uint8Array): Promise<void>;
  /** Page-to-native bytes are only delivered on duplex channels. */
  readonly messages: AsyncIterable<Uint8Array>;
}

export interface NativePluginChannel {
  readonly name: string;
  /** Returning or throwing ends this channel. Keep running while the channel is needed. */
  readonly open: (context: NativePluginChannelContext) => void | Promise<void>;
}

const MAX_NATIVE_CHANNELS = 64;
const factoryHosts = new WeakMap<NativePluginHost, (name: unknown) => boolean>();
const entered = new WeakSet<NativePluginHost>();
const registrations = new WeakMap<NativePluginHost, readonly NativePluginChannel[]>();

/** Manager-only factory boundary, entered after code consent and scoped to its exact host.
 * Runtime does not depend on protocol: core supplies the same name validator used for pages. */
export async function withNativePluginChannelRegistration<T>(host: NativePluginHost, validName: (name: unknown) => boolean, factory: () => T | Promise<T>): Promise<T> {
  host.settings();
  if (entered.has(host)) throw new Error("Native channel factory already entered");
  entered.add(host);
  factoryHosts.set(host, validName);
  try { return await factory(); }
  finally { factoryHosts.delete(host); }
}

/** Call once in the approved native factory. A copied host or source cannot publish channels. */
export function registerNativePluginChannels(host: NativePluginHost, channels: readonly NativePluginChannel[]): void {
  const validName = factoryHosts.get(host);
  if (!validName) throw new Error("Native channel registration requires the active factory host");
  host.settings();
  if (registrations.has(host) || !Array.isArray(channels) || channels.length > MAX_NATIVE_CHANNELS) {
    throw new Error("Native channel registration already owned or exceeds limit");
  }
  const names = new Set<string>();
  const copy: NativePluginChannel[] = [];
  for (const channel of channels) {
    const name = channel?.name, open = channel?.open;
    if (typeof name !== "string" || !validName(name) || names.has(name) || typeof open !== "function") {
      throw new Error("Invalid native channel registration");
    }
    names.add(name);
    copy.push(Object.freeze({ name, open }));
  }
  host.onDispose(() => { registrations.delete(host); });
  registrations.set(host, Object.freeze(copy));
}

/** Manager lookup by the exact loaded host, not source metadata or a caller-provided plugin id. */
export function nativePluginChannels(host: NativePluginHost): readonly NativePluginChannel[] {
  const channels = registrations.get(host);
  if (!channels) return [];
  host.settings();
  return channels;
}
