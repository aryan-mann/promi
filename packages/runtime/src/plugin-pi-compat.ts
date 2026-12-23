import { registerNativePluginCommands, type NativeCommandContext } from "./plugin-commands.js";
import type { NativePluginHost } from "./plugin-contract.js";
import { registerNativePluginProviders, type NativeProviderConfig } from "./plugin-providers.js";

/** The `ctx.ui` subset Pi command handlers commonly use, mapped onto Promi's command context. */
export interface PiCompatCommandContext {
  readonly hasUI: true;
  readonly signal: AbortSignal;
  readonly ui: {
    notify(message: string, level?: "info" | "warning" | "error"): void;
    select(title: string, options: readonly string[]): Promise<string | undefined>;
    confirm(title: string, message?: string): Promise<boolean>;
    /** Promi commands have no free-text prompt yet: this rejects with a clear message. */
    input(title: string, placeholder?: string): Promise<string | undefined>;
    /** Accepted and ignored: Promi has no extension status bar. */
    setStatus(key: string, text?: string): void;
  };
}
export interface PiCompatCommand {
  readonly description?: string;
  handler(args: string, ctx: PiCompatCommandContext): void | Promise<void>;
}
/** The provider-related part of Pi's coding-agent `ExtensionAPI`. */
export interface PiProviderExtensionApi {
  registerProvider(name: string, config: NativeProviderConfig): void;
  unregisterProvider(name: string): void;
  registerCommand(name: string, command: PiCompatCommand): void;
}

// Pi ExtensionAPI members a provider package might reach for. They fail loudly instead of
// silently doing nothing, so an unsupported package is obvious when it loads.
const UNSUPPORTED = ["on", "registerTool", "registerShortcut", "registerFlag", "getFlag", "registerMessageRenderer", "sendMessage",
  "sendUserMessage", "appendEntry", "setSessionName", "getSessionName", "setLabel", "exec", "getActiveTools", "getAllTools",
  "setActiveTools", "getCommands", "setModel", "getThinkingLevel", "setThinkingLevel", "registerEditor"] as const;

function context(ctx: NativeCommandContext): PiCompatCommandContext {
  return Object.freeze({ hasUI: true as const, signal: ctx.signal, ui: Object.freeze({
    notify: (message: string, level?: "info" | "warning" | "error") => ctx.notify(String(message), level),
    select: (title: string, options: readonly string[]) => ctx.select(title, options),
    confirm: async (title: string, message?: string) => (await ctx.select(message ? `${title}\n\n${message}` : title, ["Yes", "No"])) === "Yes",
    input: async (title: string) => { throw new Error(`${title}: text prompts aren't available in Promi commands yet. Pass the value as a command argument instead.`); },
    setStatus: () => {},
  }) });
}

/**
 * Run Pi coding-agent provider code in a native plugin:
 *
 * ```js
 * export default async host => {
 *   const pi = createPiProviderCompat(host);
 *   await piProviderExtension(pi.api);   // calls pi.registerProvider(...)
 *   pi.finish();                          // publishes any pi.registerCommand(...) commands
 *   return defineExtension({ name: "plugin.my-provider" });
 * };
 * ```
 *
 * Providers can be registered or removed later, for example after background discovery.
 * Commands must be registered before `finish()`.
 */
export function createPiProviderCompat(host: NativePluginHost): { readonly api: PiProviderExtensionApi; finish(): void } {
  const providers = registerNativePluginProviders(host);
  const commands: Array<{ name: string; command: PiCompatCommand }> = [];
  let finished = false;
  const api: Record<string, unknown> = {
    registerProvider: (name: string, config: NativeProviderConfig) => providers.register(name, config),
    unregisterProvider: (name: string) => providers.unregister(name),
    registerCommand: (name: string, command: PiCompatCommand) => {
      if (finished) throw new Error("Pi commands must be registered before finish()");
      if (!command || typeof command.handler !== "function") throw new Error(`Pi command ${name} needs a handler`);
      commands.push({ name, command });
    },
  };
  for (const name of UNSUPPORTED) api[name] = () => { throw new Error(`pi.${name}() isn't supported for Pi provider packages in Promi`); };
  return Object.freeze({
    api: Object.freeze(api) as unknown as PiProviderExtensionApi,
    finish() {
      if (finished) return;
      finished = true;
      if (!commands.length) return;
      registerNativePluginCommands(host, commands.map(({ name, command }) => ({
        name, description: (command.description ?? name).slice(0, 500),
        execute: (args: string, ctx: NativeCommandContext) => command.handler(args, context(ctx)),
      })));
    },
  });
}
