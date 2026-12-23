import { isAbsolute } from "node:path";
import type { NativePluginHost, NativePluginSource } from "./plugin-contract.js";

/**
 * A skill a native plugin adds while it runs. Promi copies it into the profile when the plugin
 * registers it and deletes the copy when the plugin unregisters it or unloads, so later edits
 * to the original reach chats only by registering again.
 *
 * - `{ path }`: an absolute folder containing `SKILL.md` (with any files it refers to), or an
 *   absolute Markdown file, which becomes the skill's `SKILL.md`.
 * - `{ markdown, files? }`: the `SKILL.md` text, plus optional extra text files by relative path.
 */
export type NativeSkillSource =
  | { readonly path: string }
  | { readonly markdown: string; readonly files?: Readonly<Record<string, string>> };

/**
 * An MCP server a native plugin adds while it runs, in the `mcp.json` server format (for example
 * `{ "type": "streamable-http", "url": "https://…" }` or `{ "command": "…", "args": […] }`).
 * Promi lists it in Settings → Connections as the plugin's, turned off until the user turns it on.
 * Changing the definition turns it off again.
 */
export type NativeMcpServerDefinition = { readonly [key: string]: NativeJsonValue };
type NativeJsonValue = string | number | boolean | null | readonly NativeJsonValue[] | { readonly [key: string]: NativeJsonValue };

export interface NativePluginResourceRegistrar<T> {
  /** Add or replace `name`. */
  register(name: string, value: T): void;
  unregister(name: string): void;
}

type Kind = "skills" | "mcpServers";
interface Registration { readonly entries: Map<string, unknown>; live: boolean }
const registrations: Record<Kind, WeakMap<NativePluginSource, Registration>> = { skills: new WeakMap(), mcpServers: new WeakMap() };
const listeners: Record<Kind, Set<() => void>> = { skills: new Set(), mcpServers: new Set() };
const LIMITS: Record<Kind, number> = { skills: 64, mcpServers: 32 };
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
const SKILL_FILE = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]*\/){0,8}[A-Za-z0-9_][A-Za-z0-9._-]*$/u;

function changed(kind: Kind): void {
  for (const listener of [...listeners[kind]]) { try { listener(); } catch { /* Listener failures are the host's own diagnostics. */ } }
}

function checkSkill(name: string, value: NativeSkillSource): NativeSkillSource {
  if (typeof name !== "string" || !SKILL_NAME.test(name)) throw new Error("Skill names are lower-case words joined by hyphens, at most 64 characters");
  if (!value || typeof value !== "object") throw new Error(`Skill ${name}: expected { path } or { markdown }`);
  if ("path" in value) {
    if (typeof value.path !== "string" || !isAbsolute(value.path)) throw new Error(`Skill ${name}: path must be absolute`);
    return Object.freeze({ path: value.path });
  }
  if (typeof value.markdown !== "string" || !value.markdown.trim() || value.markdown.length > 256 * 1024) throw new Error(`Skill ${name}: markdown must be 1 byte to 256 KiB`);
  const files: Record<string, string> = {};
  let total = value.markdown.length;
  for (const [path, content] of Object.entries(value.files ?? {})) {
    if (!SKILL_FILE.test(path) || path.split("/").some(part => part === "." || part === "..") || path === "SKILL.md") throw new Error(`Skill ${name}: invalid file path ${path}`);
    if (typeof content !== "string") throw new Error(`Skill ${name}: ${path} must be text`);
    total += content.length;
    files[path] = content;
  }
  if (Object.keys(files).length > 200 || total > 5 * 1024 * 1024) throw new Error(`Skill ${name}: at most 200 files and 5 MiB`);
  return Object.freeze({ markdown: value.markdown, files: Object.freeze(files) });
}

function checkServer(name: string, value: NativeMcpServerDefinition): NativeMcpServerDefinition {
  if (typeof name !== "string" || !SERVER_NAME.test(name)) throw new Error("MCP server names are letters, digits, _ and -, at most 64 characters");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`MCP server ${name}: definition must be an object`);
  let json: string;
  try { json = JSON.stringify(value); } catch { throw new Error(`MCP server ${name}: definition must be JSON`); }
  if (json.length > 64 * 1024) throw new Error(`MCP server ${name}: definition must be at most 64 KiB`);
  const copy = JSON.parse(json) as Record<string, NativeJsonValue>;
  if (JSON.stringify(copy) !== json) throw new Error(`MCP server ${name}: definition must be plain JSON`);
  // A plugin can't preselect a private credential or bypass the user's choice to turn it on.
  for (const key of ["hostCredential", "disabled", "enabled"]) if (Object.hasOwn(copy, key)) throw new Error(`MCP server ${name}: ${key} is set by Promi, not the plugin`);
  return Object.freeze(copy);
}

function registrar<T>(kind: Kind, host: NativePluginHost, check: (name: string, value: T) => T): NativePluginResourceRegistrar<T> {
  host.settings();
  if (registrations[kind].has(host.source)) throw new Error(`Native ${kind} registration already owned for this source`);
  const record: Registration = { entries: new Map(), live: true };
  registrations[kind].set(host.source, record);
  try {
    host.onDispose(() => {
      record.live = false;
      if (registrations[kind].get(host.source) === record) registrations[kind].delete(host.source);
      if (record.entries.size) { record.entries.clear(); changed(kind); }
    });
  } catch (error) { record.live = false; registrations[kind].delete(host.source); throw error; }
  const assertLive = () => { if (!record.live || registrations[kind].get(host.source) !== record) throw new Error("Native plugin source retired"); };
  return Object.freeze({
    register(name: string, value: T) {
      assertLive();
      const checked = check(name, value);
      if (!record.entries.has(name) && record.entries.size >= LIMITS[kind]) throw new Error(`A plugin can register at most ${LIMITS[kind]} ${kind === "skills" ? "skills" : "MCP servers"}`);
      record.entries.set(name, checked); changed(kind);
    },
    unregister(name: string) { assertLive(); if (record.entries.delete(name)) changed(kind); },
  });
}

/** Call once in an approved native factory; register skills any time until the plugin unloads. */
export function registerNativePluginSkills(host: NativePluginHost): NativePluginResourceRegistrar<NativeSkillSource> {
  return registrar("skills", host, checkSkill);
}
/** Call once in an approved native factory; register MCP servers any time until the plugin unloads. */
export function registerNativePluginMcpServers(host: NativePluginHost): NativePluginResourceRegistrar<NativeMcpServerDefinition> {
  return registrar("mcpServers", host, checkServer);
}

/** Host lookup only: the current skills of this exact source incarnation. */
export function nativePluginSkills(source: NativePluginSource): ReadonlyMap<string, NativeSkillSource> {
  const record = registrations.skills.get(source);
  return record?.live ? new Map(record.entries as Map<string, NativeSkillSource>) : new Map();
}
/** Host lookup only: the current MCP servers of this exact source incarnation. */
export function nativePluginMcpServers(source: NativePluginSource): ReadonlyMap<string, NativeMcpServerDefinition> {
  const record = registrations.mcpServers.get(source);
  return record?.live ? new Map(record.entries as Map<string, NativeMcpServerDefinition>) : new Map();
}
/** Host only: called after any plugin skill is added, replaced or removed. */
export function subscribeNativePluginSkills(listener: () => void): () => void {
  listeners.skills.add(listener); return () => { listeners.skills.delete(listener); };
}
/** Host only: called after any plugin MCP server is added, replaced or removed. */
export function subscribeNativePluginMcpServers(listener: () => void): () => void {
  listeners.mcpServers.add(listener); return () => { listeners.mcpServers.delete(listener); };
}
