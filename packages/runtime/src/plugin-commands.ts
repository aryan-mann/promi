import type { Conversation } from "@earendil-works/pi-durable";
import type { NativeContext, NativePluginHost, NativePluginSource } from "./plugin-contract.js";

/** Native user-command contract 1. No Coding Agent context or callback is accepted. */
export interface NativeCommandCompletion { readonly value: string; readonly label: string; readonly description?: string }
export interface NativeCommandReadContext {
  readonly chatId: string;
  /** The actual native conversation, exposed only for committed read APIs. No Models,
   * root alias, AgentSession or unchecked tool execution capability is supplied. */
  readonly conversation: Pick<Conversation, "id" | "entries" | "context">;
  readonly signal: AbortSignal;
  readonly nativeContext: NativeContext;
  assertCurrent(): void;
}
export interface NativeCommandContext extends NativeCommandReadContext {
  notify(message: string, level?: "info" | "warning" | "error"): void;
  select(title: string, choices: readonly string[]): Promise<string | undefined>;
  /** Host routes this through ordinary product message admission, never raw native submit. */
  submit(text: string): Promise<void>;
}
export interface NativePluginCommand {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly execution?: "idle" | "immediate";
  complete?(prefix: string, context: NativeCommandReadContext): readonly NativeCommandCompletion[] | Promise<readonly NativeCommandCompletion[]>;
  execute(argumentsText: string, context: NativeCommandContext): void | Promise<void>;
}
interface Registered { commands: readonly NativePluginCommand[]; assertCurrent(): void }
const registrations = new WeakMap<NativePluginSource, Registered>();
/** Call in an approved native factory. The manager's EXACT source object is the lookup
 * key; copied metadata cannot publish commands. onDispose retires this source incarnation.
 * Trusted Node code is not sandboxed; completion callbacks must be read-only. */
export function registerNativePluginCommands(host: NativePluginHost, commands: readonly NativePluginCommand[]): void {
  host.settings();
  if (registrations.has(host.source) || !Array.isArray(commands) || commands.length > 64) throw new Error("Native command registration already owned or exceeds limit");
  const names = new Set<string>();
  const copied = commands.map(command => {
    if (!command || typeof command.name !== "string" || !/^[a-z][a-z0-9_.:-]{0,127}$/u.test(command.name) || command.name.startsWith("skill:") || names.has(command.name) ||
        typeof command.description !== "string" || command.description.length > 500 ||
        (command.argumentHint !== undefined && (typeof command.argumentHint !== "string" || command.argumentHint.length > 200)) || typeof command.execute !== "function" ||
        (command.complete !== undefined && typeof command.complete !== "function") ||
        (command.execution !== undefined && command.execution !== "idle" && command.execution !== "immediate")) throw new Error("Invalid native command registration");
    names.add(command.name);
    return Object.freeze({ name: command.name, description: command.description,
      ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
      execution: command.execution ?? "idle", execute: command.execute,
      ...(command.complete ? { complete: command.complete } : {}),
    });
  });
  let live = true;
  const record: Registered = { commands: Object.freeze(copied), assertCurrent() { if (!live || registrations.get(host.source) !== record) throw new Error("Native command source retired"); host.settings(); } };
  registrations.set(host.source, record);
  try { host.onDispose(() => { live = false; if (registrations.get(host.source) === record) registrations.delete(host.source); }); }
  catch (error) { live = false; registrations.delete(host.source); throw error; }
}
/** Host catalogue lookup only. Actual execution still needs authenticated product caller
 * capture, command scheduling, source checks and typed completion validation in core. */
export function nativePluginCommands(source: NativePluginSource): readonly NativePluginCommand[] {
  const record = registrations.get(source); if (!record) return [];
  record.assertCurrent(); return record.commands;
}
