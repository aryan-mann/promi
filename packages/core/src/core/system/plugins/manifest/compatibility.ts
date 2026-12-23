import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { errorMessage, isContainedRegularFile, isRecord } from "./helpers.js";

export const OPENAI_NAMESPACE = "com.openai";
const openAiInterfaceSchema = z.object({
  displayName: z.string().min(1).max(120).optional(),
  shortDescription: z.string().min(1).max(500).optional(),
});

interface OpenAiPresentation {
  readonly displayName?: string;
  readonly shortDescription?: string;
}

/**
 * OpenAI presentation for a portable plugin, as OpenAI defines it: `extensions["com.openai"]` in the
 * root plugin.json when it is an object, otherwise the `.codex-plugin/plugin.json` compatibility
 * overlay; the two are never merged. Only `interface.displayName` and `interface.shortDescription`
 * are used, and only where Promi's own fields and the root manifest say nothing. Root identity
 * (name, version, description) always comes from the root plugin.json.
 */
export function readOpenAiPresentation(
  pluginRoot: string,
  pluginName: string,
  inline: Record<string, unknown> | undefined,
  onDiagnostic: (message: string) => void,
): OpenAiPresentation {
  let source: Record<string, unknown> | undefined = inline;
  let origin = `extensions.${OPENAI_NAMESPACE}`;
  const defaultHooks = existsSync(join(pluginRoot, "hooks", "hooks.json"));
  if (source === undefined) {
    const overlay = join(pluginRoot, ".codex-plugin", "plugin.json");
    if (!existsSync(overlay)) {
      if (defaultHooks) onDiagnostic(`Agent Plugin ${pluginName}: Promi does not run Codex lifecycle hooks; they are ignored`);
      return {};
    }
    origin = ".codex-plugin/plugin.json";
    if (!isContainedRegularFile(pluginRoot, overlay)) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores ${origin}: it must be a regular file inside the plugin`);
      return {};
    }
    try {
      const raw: unknown = JSON.parse(readFileSync(overlay, "utf8"));
      if (!isRecord(raw)) throw new Error("it must be an object");
      source = raw;
    } catch (error) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores ${origin}: ${errorMessage(error)}`);
      return {};
    }
  }
  if (source.hooks !== undefined || defaultHooks) {
    onDiagnostic(`Agent Plugin ${pluginName}: Promi does not run Codex lifecycle hooks; they are ignored`);
  }
  if (source.apps !== undefined) {
    onDiagnostic(`Agent Plugin ${pluginName}: Promi does not use OpenAI registered app mappings (apps); configure MCP servers in mcp.json`);
  }
  const parsed = openAiInterfaceSchema.safeParse(source.interface ?? {});
  if (!parsed.success) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores the interface in ${origin}: ${z.prettifyError(parsed.error)}`);
    return {};
  }
  return {
    ...(parsed.data.displayName ? { displayName: parsed.data.displayName } : {}),
    ...(parsed.data.shortDescription ? { shortDescription: parsed.data.shortDescription } : {}),
  };
}

/** Why a directory with only a Codex or Claude plugin manifest is not loaded, or `undefined`. */
export function compatibilityOnlyLayout(directory: string): string | undefined {
  for (const [folder, product] of [[".codex-plugin", "Codex"], [".claude-plugin", "Claude"]] as const) {
    if (existsSync(join(directory, folder, "plugin.json"))) {
      return `has only a ${product} compatibility manifest (${folder}/plugin.json). ` +
        "Promi loads portable Agent Plugins: add a root plugin.json with the Agent Plugins 1.0 schema " +
        `(keep ${folder}/plugin.json for ${product} if you like).`;
    }
  }
  return undefined;
}
