import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { packageSourceString, type PluginPackageSource } from "../definition.js";
import { PROMI_FILE_PREFIX, PROMI_NAMESPACE } from "./constants.js";
import { contributionGeneration, readPluginStylesheet } from "./entries.js";
import type { PromiExtension } from "./extension.js";
import { errorMessage, isContainedDirectory, isContainedRegularFile, isRecord } from "./helpers.js";
import type { AgentPluginMcpOverride, AgentPluginStylesheet } from "./types.js";

/**
 * The plugin's Pi package. A local package must be under `./com.promi/` and stay inside the
 * plugin; it is returned as an absolute path. Remote sources (`git:`, `npm:`, URLs) pass through.
 * `promi:` aliases and paths elsewhere on the machine are refused.
 */
export function readPackage(
  pluginRoot: string,
  pluginName: string,
  declared: PluginPackageSource | undefined,
  onDiagnostic: (message: string) => void,
): PluginPackageSource | undefined {
  if (declared === undefined) return undefined;
  const source = packageSourceString(declared);
  const refuse = (reason: string): undefined => {
    onDiagnostic(`Agent Plugin ${pluginName} ignores invalid ${PROMI_NAMESPACE}.package: ${reason}`);
    return undefined;
  };
  if (source.startsWith("promi:")) return refuse("promi: packages are reserved for Promi's built-in plugins");
  const local = source.startsWith(".") || source.startsWith("/") || source.startsWith("~") || isAbsolute(source)
    || /^[A-Za-z]:[\\/]/u.test(source);
  if (!local) return declared;
  if (!source.startsWith(PROMI_FILE_PREFIX) || source.split(/[\\/]/u).slice(1).some((part) => part === "." || part === "..")) {
    return refuse(`a local package must be under ${PROMI_FILE_PREFIX} inside the plugin, without . or .. parts`);
  }
  const path = resolve(pluginRoot, source);
  if (!isContainedDirectory(pluginRoot, path) && !isContainedRegularFile(pluginRoot, path)) {
    return refuse(`${source} must exist inside the plugin`);
  }
  return typeof declared === "string" ? path : { ...declared, source: path };
}

export function readStylesheet(
  pluginRoot: string,
  pluginName: string,
  stylesheet: string | undefined,
  onDiagnostic: (message: string) => void,
): { stylesheet?: AgentPluginStylesheet } {
  if (!stylesheet) return {};
  const path = resolve(pluginRoot, stylesheet);
  const content = readPluginStylesheet(pluginRoot, path);
  if (typeof content !== "string") {
    onDiagnostic(`Agent Plugin ${pluginName} ignores its stylesheet: ${content.problem}`);
    return {};
  }
  return { stylesheet: { path, generation: contributionGeneration(Buffer.from(content, "utf8")) } };
}

export function readSkillPaths(
  pluginRoot: string,
  pluginName: string,
  onDiagnostic: (message: string) => void,
): readonly string[] {
  const skillsRoot = join(pluginRoot, "skills");
  if (!existsSync(skillsRoot)) return [];
  if (!isContainedDirectory(pluginRoot, skillsRoot)) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores skills because skills/ is not a contained directory`);
    return [];
  }

  const skillPaths: string[] = [];
  let names: string[];
  try {
    names = readdirSync(skillsRoot).sort();
  } catch (error) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores skills: ${errorMessage(error)}`);
    return [];
  }
  for (const name of names) {
    const candidate = join(skillsRoot, name);
    let skillRoot: string;
    try {
      if (!statSync(candidate).isDirectory()) continue;
      skillRoot = realpathSync(candidate);
    } catch (error) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores skill ${name}: ${errorMessage(error)}`);
      continue;
    }
    if (!isContainedDirectory(pluginRoot, skillRoot)) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores skill outside its package root: ${name}`);
      continue;
    }
    const skillFile = join(skillRoot, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    if (!isContainedRegularFile(pluginRoot, skillFile)) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores invalid skill file: ${name}/SKILL.md`);
      continue;
    }
    skillPaths.push(skillRoot);
  }
  return skillPaths;
}

export function readMcpOverrides(
  pluginRoot: string,
  pluginName: string,
  mcp: PromiExtension["mcp"],
  onDiagnostic: (message: string) => void,
): Readonly<Record<string, AgentPluginMcpOverride>> {
  const serverNames = new Set(Object.keys(mcp ?? {}));
  if (serverNames.size === 0) return {};
  const mcpPath = join(pluginRoot, "mcp.json");
  if (!isContainedRegularFile(pluginRoot, mcpPath)) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores com.promi.mcp because mcp.json is missing or invalid`);
    return {};
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(mcpPath, "utf8"));
  } catch (error) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores com.promi.mcp: ${errorMessage(error)}`);
    return {};
  }
  const servers = isRecord(raw) && isRecord(raw.mcpServers) ? raw.mcpServers : undefined;
  if (!servers) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores com.promi.mcp because mcpServers is invalid`);
    return {};
  }

  const overrides: Record<string, AgentPluginMcpOverride> = {};
  for (const serverName of serverNames) {
    if (!Object.hasOwn(servers, serverName)) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores com.promi.mcp for unknown MCP server ${serverName}`);
      continue;
    }
    const entry = mcp?.[serverName];
    overrides[formatAgentPluginServerName(pluginName, serverName)] = {
      ...(entry?.oauthClientId ? {
        auth: "oauth" as const,
        oauth: { clientId: entry.oauthClientId },
      } : {}),
      ...(entry?.lifecycle ? { lifecycle: entry.lifecycle } : {}),
    };
  }
  return overrides;
}

export function formatAgentPluginServerName(pluginName: string, serverName: string): string {
  const pluginPart = normalizeServerNamePart(pluginName, "plugin");
  const serverPart = normalizeServerNamePart(serverName, "server");
  return `${pluginPart}__${serverPart}`;
}

function normalizeServerNamePart(value: string, fallback: string): string {
  return value.replace(/[^A-Za-z0-9_-]+/gu, "_").replace(/^[_-]+|[_-]+$/gu, "") || fallback;
}
