import { hostCommandNames } from "../../chats/host-commands.js";
import { appCommandCompletionSchema, appCommandSchema, type AppCommand, type AppCommandCompletion } from "@promi/protocol";
import { nativePluginCommands, type NativeCommandContext, type NativeCommandReadContext, type NativePluginCommand, type NativePluginSource } from "@promi/runtime/plugins";
import type { NativePluginManager } from "./manager.js";

/** New native callbacks only. The caller is the authenticated human command front door,
 * not a model tool or a captured Coding Agent command registration. The parent owns actual
 * ready-row capture, lifecycle admission/serialization and idle waiting. */
export interface NativeCommandExecutionHost {
  withContext<T>(id: string, execution: "idle" | "immediate" | "completion", operation: (context: NativeCommandContext) => Promise<T>): Promise<T>;
}
export function createNativePluginCommands(options: {
  plugins(): NativePluginManager;
  host: NativeCommandExecutionHost;
}) {
  const tails = new Map<string, Promise<void>>();
  function catalogue() {
    const result = new Map<string, { source: NativePluginSource; command: NativePluginCommand }>();
    const manager = options.plugins();
    for (const { source } of manager.nativePublications()) {
      for (const command of nativePluginCommands(source)) {
        if (hostCommandNames.has(command.name)) continue;
        if (result.has(command.name)) throw new Error(`Native command name conflicts with an existing command: ${command.name}`);
        result.set(command.name, { source, command });
      }
    }
    return result;
  }
  async function scoped<T>(id: string, source: NativePluginSource, mode: "idle" | "immediate" | "completion", run: (ctx: NativeCommandContext) => Promise<T>): Promise<T> {
    const manager = options.plugins(), pin = manager.captureSource(source);
    try {
      return await options.host.withContext(id, mode, async actual => {
        const check = () => { actual.assertCurrent(); pin.assertCurrent(); actual.signal.throwIfAborted();
          if (actual.chatId !== id || manager.activeSource(source.plugin) !== source) throw new Error("Original native command caller/source expired"); };
        check();
        const context: NativeCommandContext = Object.freeze({ chatId: actual.chatId, conversation: actual.conversation,
          signal: AbortSignal.any([actual.signal, pin.signal]), nativeContext: actual.nativeContext, assertCurrent: check,
          notify(message: string, level?: "info" | "warning" | "error") { check(); actual.notify(message, level); check(); },
          async select(title: string, choices: readonly string[]) { check(); const value = await actual.select(title, choices); check(); return value; },
          async submit(text: string) { check(); await actual.submit(text); check(); },
        });
        const value = await run(context); check(); return value;
      });
    } finally { pin.dispose(); }
  }
  return {
    commands(): AppCommand[] {
      return [...catalogue().values()].map(({ command }) => appCommandSchema.parse({ name: command.name, description: command.description, source: "command",
        ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }) })).sort((a, b) => a.name.localeCompare(b.name));
    },
    async complete(id: string, name: string, prefix: string): Promise<AppCommandCompletion[] | undefined> {
      if (prefix.length > 2000) throw new Error("Command prefix exceeds limit");
      const entry = catalogue().get(name); if (!entry) return undefined;
      return scoped(id, entry.source, "completion", async ctx => {
        if (!entry.command.complete) return [];
        const read: NativeCommandReadContext = Object.freeze({ chatId: ctx.chatId, conversation: ctx.conversation, signal: ctx.signal, nativeContext: ctx.nativeContext, assertCurrent: ctx.assertCurrent });
        const items = await entry.command.complete(prefix, read);
        if (!Array.isArray(items) || items.length > 50) throw new Error("Native command completion limit exceeded");
        return items.map(item => appCommandCompletionSchema.parse(item));
      });
    },
    async dispatch(id: string, command: { name: string; args: string }, hasAttachments = false): Promise<boolean> {
      const entry = catalogue().get(command.name); if (!entry) return false;
      if (hasAttachments) throw new Error("Commands do not accept attachments");
      const operation = (tails.get(id) ?? Promise.resolve()).then(() => scoped(id, entry.source, entry.command.execution ?? "idle", async ctx => { await entry.command.execute(command.args, ctx); }));
      const tail = operation.then(() => {}, () => {});
      tails.set(id, tail);
      void tail.then(() => { if (tails.get(id) === tail) tails.delete(id); });
      await operation; return true;
    },
  };
}
export type NativePluginCommandService = ReturnType<typeof createNativePluginCommands>;
