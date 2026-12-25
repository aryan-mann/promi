import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { AppPaths } from "@promi/config";
import { canonical } from "@promi/runtime";
import {
  nativePluginMcpServers, nativePluginSkills, subscribeNativePluginMcpServers, subscribeNativePluginSkills,
  type NativeMcpServerDefinition, type NativeSkillSource, type NativePluginSource,
} from "@promi/runtime/plugins";
import { formatAgentPluginServerName, type DiscoveredAgentPlugin } from "./manifest.js";
import type { NativePluginManager } from "./manager.js";

/** An MCP server a plugin brings: from its `mcp.json` or registered by its code. */
export interface PluginMcpServer {
  readonly name: string;
  readonly plugin: string;
  readonly definition: Readonly<Record<string, unknown>>;
  /** The profile copy Promi reads it from (`plugin-runtime/mcp/<plugin>.json`). */
  readonly file: string;
  /** Identity of the exact definition; the user's choice to turn it on is pinned to it. */
  readonly digest: string;
}

const SKILL_LIMITS = { files: 200, bytes: 5 * 1024 * 1024, depth: 8 };
const SKIP = new Set([".git", "node_modules", ".DS_Store"]);

/** Copy a registered skill into `target` (a fresh folder), refusing symlinks and oversized trees. */
function copySkill(source: NativeSkillSource, target: string): void {
  mkdirSync(target, { recursive: false, mode: 0o700 });
  if ("markdown" in source) {
    writeFileSync(join(target, "SKILL.md"), source.markdown, { mode: 0o600 });
    for (const [path, content] of Object.entries(source.files ?? {})) {
      mkdirSync(dirname(join(target, path)), { recursive: true, mode: 0o700 });
      writeFileSync(join(target, path), content, { mode: 0o600 });
    }
    return;
  }
  const stat = lstatSync(source.path);
  if (stat.isSymbolicLink()) throw new Error("skill path is a symlink");
  if (stat.isFile()) {
    if (!/\.md$/iu.test(source.path) || stat.size > SKILL_LIMITS.bytes) throw new Error("a skill file must be Markdown, at most 5 MiB");
    copyFileSync(source.path, join(target, "SKILL.md"));
    return;
  }
  if (!stat.isDirectory()) throw new Error("skill path is neither a folder nor a file");
  if (!existsSync(join(source.path, "SKILL.md")) || !lstatSync(join(source.path, "SKILL.md")).isFile()) throw new Error("skill folder has no SKILL.md");
  let files = 0, bytes = 0;
  const walk = (from: string, to: string, depth: number) => {
    if (depth > SKILL_LIMITS.depth) throw new Error("skill folder is too deep");
    for (const name of readdirSync(from).sort()) {
      if (SKIP.has(name)) continue;
      const path = join(from, name), entry = lstatSync(path);
      if (entry.isSymbolicLink()) throw new Error(`skill folder contains a symlink: ${relative(source.path, path)}`);
      if (entry.isDirectory()) { mkdirSync(join(to, name), { mode: 0o700 }); walk(path, join(to, name), depth + 1); continue; }
      if (!entry.isFile()) continue;
      if (++files > SKILL_LIMITS.files || (bytes += entry.size) > SKILL_LIMITS.bytes) throw new Error("skill folder exceeds 200 files or 5 MiB");
      copyFileSync(path, join(to, name));
    }
  };
  walk(source.path, target, 0);
}

/** Servers in a plugin's own `mcp.json`, with its `com.promi.mcp` metadata applied. */
function staticServers(plugin: DiscoveredAgentPlugin, report: (message: string) => void): Map<string, Record<string, unknown>> {
  const servers = new Map<string, Record<string, unknown>>();
  if (!plugin.hasMcpServers) return servers;
  try {
    const raw = JSON.parse(readFileSync(join(plugin.root, "mcp.json"), "utf8")) as { mcpServers?: unknown };
    const entries = raw && typeof raw.mcpServers === "object" && raw.mcpServers && !Array.isArray(raw.mcpServers) ? Object.entries(raw.mcpServers) : undefined;
    if (!entries) { report(`${plugin.definition.id}: mcp.json has no mcpServers object, so its servers weren't added.`); return servers; }
    for (const [server, definition] of entries.slice(0, 32)) {
      if (!definition || typeof definition !== "object" || Array.isArray(definition)) { report(`${plugin.definition.id}: MCP server ${server} in mcp.json isn't an object.`); continue; }
      const name = formatAgentPluginServerName(plugin.definition.id, server);
      const { hostCredential: _credential, disabled: _disabled, enabled: _enabled, ...rest } = definition as Record<string, unknown>;
      servers.set(name, { ...rest, ...(plugin.mcpOverrides[name] ?? {}) });
    }
  } catch { report(`${plugin.definition.id}: mcp.json couldn't be read, so its servers weren't added.`); }
  return servers;
}

/**
 * Keeps the profile's copies of plugin-provided skills and MCP servers in step with the enabled
 * plugins. Everything lives under `<profile>/plugin-runtime/`, which is cleared at startup:
 *
 * - `skills/<plugin>/<skill>/` for skills registered with `registerNativePluginSkills()`. The skill
 *   catalogue reads them like a plugin's own `skills/` folders.
 * - `mcp/<plugin>.json` for servers in a plugin's `mcp.json` or registered with
 *   `registerNativePluginMcpServers()`. Connections lists them, turned off until the user turns
 *   each on (`plugin-mcp-servers.json`, pinned to the exact definition).
 */
export function bindNativePluginRuntimeResources(o: {
  paths: AppPaths;
  plugins(): NativePluginManager | undefined;
  /** The set of copied skill folders changed. */
  onSkillsChanged(): void;
  /** The set of plugin MCP servers or their definitions changed. */
  onMcpServersChanged(): void;
  onDiagnostic(message: string): void;
}) {
  const root = join(o.paths.root, "plugin-runtime");
  const skillsRoot = join(root, "skills"), mcpRoot = join(root, "mcp");
  const enabledFile = join(o.paths.root, "plugin-mcp-servers.json");
  // Copies are derived state: anything left from an earlier run is stale.
  rmSync(root, { recursive: true, force: true });
  const skills = new Map<string, { source: NativePluginSource; spec: NativeSkillSource; dir: string }>();
  let servers = new Map<string, PluginMcpServer>();
  const reported = new Set<string>();
  let closed = false, queued = false;
  const report = (message: string) => { if (reported.has(message)) return; reported.add(message); o.onDiagnostic(message); };

  function syncSkills(manager: NativePluginManager): boolean {
    const desired = new Map<string, { source: NativePluginSource; spec: NativeSkillSource; plugin: string; name: string }>();
    for (const { id, source } of manager.enabledPlugins()) {
      for (const [name, spec] of nativePluginSkills(source)) desired.set(`${id}/${name}`, { source, spec, plugin: id, name });
    }
    let changed = false;
    for (const [key, copy] of skills) {
      const next = desired.get(key);
      if (next && next.source === copy.source && next.spec === copy.spec) continue;
      rmSync(copy.dir, { recursive: true, force: true }); skills.delete(key); changed = true;
    }
    for (const [key, next] of desired) {
      if (skills.has(key)) continue;
      const dir = join(skillsRoot, next.plugin, next.name), staging = join(skillsRoot, next.plugin, `.${next.name}.${randomUUID()}.tmp`);
      try {
        mkdirSync(dirname(staging), { recursive: true, mode: 0o700 });
        copySkill(next.spec, staging);
        rmSync(dir, { recursive: true, force: true });
        renameSync(staging, dir);
        skills.set(key, { source: next.source, spec: next.spec, dir }); changed = true;
      } catch (error) {
        rmSync(staging, { recursive: true, force: true });
        report(`${next.plugin}: skill ${next.name} wasn't added: ${error instanceof Error ? error.message : "copy failed"}.`);
      }
    }
    for (const plugin of existsSync(skillsRoot) ? readdirSync(skillsRoot) : []) {
      if (![...skills.values()].some(copy => dirname(copy.dir) === join(skillsRoot, plugin))) rmSync(join(skillsRoot, plugin), { recursive: true, force: true });
    }
    return changed;
  }

  function syncServers(manager: NativePluginManager): boolean {
    const next = new Map<string, PluginMcpServer>();
    const byPlugin = new Map<string, Record<string, unknown>>();
    for (const { id, plugin, source } of manager.enabledPlugins()) {
      const own = staticServers(plugin, report);
      for (const [server, definition] of nativePluginMcpServers(source)) {
        const name = formatAgentPluginServerName(plugin.definition.id, server);
        if (own.has(name)) { report(`${id}: MCP server ${server} is already in its mcp.json; the registered one was ignored.`); continue; }
        own.set(name, definition as NativeMcpServerDefinition);
      }
      const file = join(mcpRoot, `${id}.json`);
      for (const [name, definition] of own) {
        const other = next.get(name);
        if (other) { report(`${id}: MCP server ${name} is already provided by ${other.plugin}, so it wasn't added.`); continue; }
        next.set(name, { name, plugin: id, definition, file, digest: createHash("sha256").update(canonical(definition)).digest("hex") });
        (byPlugin.get(id) ?? byPlugin.set(id, {}).get(id)!)[name] = definition;
      }
    }
    const changed = canonical([...next.values()].map(s => [s.name, s.plugin, s.digest])) !== canonical([...servers.values()].map(s => [s.name, s.plugin, s.digest]));
    if (changed) {
      if (byPlugin.size) {
        mkdirSync(mcpRoot, { recursive: true, mode: 0o700 });
        const desiredFiles = new Set<string>();
        for (const [plugin, mcpServers] of byPlugin) {
          const filename = `${plugin}.json`;
          desiredFiles.add(filename);
          const file = join(mcpRoot, filename);
          const content = `${JSON.stringify({ mcpServers }, null, 2)}\n`;
          let existing: string | undefined;
          try { existing = readFileSync(file, "utf8"); } catch { /* file does not exist yet */ }
          if (existing !== content) {
            const temporary = join(mcpRoot, `.${plugin}.${randomUUID()}.tmp`);
            writeFileSync(temporary, content, { mode: 0o600 });
            chmodSync(temporary, 0o600);
            renameSync(temporary, file);
          }
        }
        for (const entry of readdirSync(mcpRoot)) {
          if (!desiredFiles.has(entry)) rmSync(join(mcpRoot, entry), { recursive: true, force: true });
        }
      } else {
        rmSync(mcpRoot, { recursive: true, force: true });
      }
      servers = next;
    }
    return changed;
  }

  function sync(): void {
    queued = false;
    const manager = o.plugins();
    if (closed || !manager) return;
    const skillsChanged = syncSkills(manager), serversChanged = syncServers(manager);
    if (skillsChanged) o.onSkillsChanged();
    if (serversChanged) o.onMcpServersChanged();
  }
  const safeSync = () => { try { sync(); } catch (error) { report(`Plugin skills and MCP servers couldn't be updated: ${error instanceof Error ? error.message : "unknown error"}.`); } };
  const schedule = () => { if (closed || queued) return; queued = true; queueMicrotask(safeSync); };
  const unsubscribe = [subscribeNativePluginSkills(schedule), subscribeNativePluginMcpServers(schedule)];
  let unsubscribeManager: (() => void) | undefined;

  type Enabled = { version: 1; enabled: Record<string, { plugin: string; digest: string }> };
  const readEnabled = (): Enabled => {
    try {
      const value = JSON.parse(readFileSync(enabledFile, "utf8")) as Enabled;
      if (value?.version === 1 && value.enabled && typeof value.enabled === "object") return value;
    } catch { /* Missing or unreadable: nothing turned on. */ }
    return { version: 1, enabled: {} };
  };

  return {
    /** Start following the manager's publications (call once it exists). */
    // Synchronous on publication, so the copies exist before Promi refreshes skills for open chats.
    attach(manager: NativePluginManager) { unsubscribeManager?.(); unsubscribeManager = manager.subscribe(safeSync); safeSync(); },
    sync,
    /** Copied skill folders, for the skill catalogue alongside the plugins' own skills. */
    skillPaths(): string[] { return [...skills.values()].map(copy => copy.dir).sort(); },
    /** Current plugin MCP servers by full server name. */
    mcpServers(): ReadonlyMap<string, PluginMcpServer> { return servers; },
    /** Whether the user turned this exact server definition on. */
    isMcpServerEnabled(server: PluginMcpServer): boolean {
      const saved = readEnabled().enabled[server.name];
      return saved?.plugin === server.plugin && saved.digest === server.digest;
    },
    /** Turn a plugin server on (pinned to its current definition) or off. */
    setMcpServerEnabled(name: string, enabled: boolean): void {
      const server = servers.get(name);
      if (!server) throw new Error(`No plugin MCP server named ${name}`);
      const state = readEnabled();
      if (enabled) state.enabled[name] = { plugin: server.plugin, digest: server.digest };
      else delete state.enabled[name];
      const temporary = `${enabledFile}.${randomUUID()}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, enabledFile);
    },
    close() {
      closed = true;
      for (const stop of unsubscribe) stop();
      unsubscribeManager?.();
      rmSync(root, { recursive: true, force: true });
      skills.clear(); servers = new Map();
    },
  };
}
export type NativePluginRuntimeResources = ReturnType<typeof bindNativePluginRuntimeResources>;
// Exposed for tests: the file name shape of a copied skill.
export const runtimeSkillFolder = (paths: Pick<AppPaths, "root">, plugin: string, name: string) => join(paths.root, "plugin-runtime", "skills", plugin, basename(name));
