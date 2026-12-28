import { readPluginDocumentation } from "../../../prompts/product-docs.js";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";

import { z } from "zod";

import { packageSourceString } from "../definition.js";
import { pluginApiVersionProblem } from "../api-versions.js";
import { OPENAI_NAMESPACE, readOpenAiPresentation } from "./compatibility.js";
import { PROMI_NAMESPACE } from "./constants.js";
import { readContributions } from "./contributions.js";
import { promiDefinition, readPromiExtension } from "./extension.js";
import { errorMessage, humanize, isContainedRegularFile, isRecord, truncate } from "./helpers.js";
import { readMcpOverrides, readPackage, readSkillPaths, readStylesheet } from "./resources.js";
import { manifestFields, manifestSchema } from "./schemas.js";
import type { DiscoveredAgentPlugin } from "./types.js";

/** Read a single resource-bearing plugin using the same containment and permission checks. */
export function readAgentPlugin(
  pluginRoot: string,
  source: string,
  onDiagnostic: (message: string) => void,
  options: { builtIn?: boolean; packageAliases?: Readonly<Record<string, string>> } = {},
): DiscoveredAgentPlugin | undefined {
  const manifestPath = join(pluginRoot, "plugin.json");
  if (!isContainedRegularFile(pluginRoot, manifestPath)) {
    onDiagnostic(`Agent Plugin at ${pluginRoot} is invalid: plugin.json must be a contained regular file`);
    return undefined;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    onDiagnostic(`Agent Plugin at ${pluginRoot} is invalid: ${errorMessage(error)}`);
    return undefined;
  }
  if (!isRecord(raw)) {
    onDiagnostic(`Agent Plugin at ${pluginRoot} is invalid: plugin.json must be an object`);
    return undefined;
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!manifestFields.has(key)) {
      onDiagnostic(`Agent Plugin at ${pluginRoot} ignores unknown plugin.json field: ${key}`);
      continue;
    }
    sanitized[key] = value;
  }
  if (sanitized.extensions !== undefined && !isRecord(sanitized.extensions)) {
    onDiagnostic(`Agent Plugin at ${pluginRoot} ignores non-object plugin.json extensions`);
    delete sanitized.extensions;
  }

  const parsed = manifestSchema.safeParse(sanitized);
  if (!parsed.success) {
    onDiagnostic(`Agent Plugin at ${pluginRoot} is invalid: ${z.prettifyError(parsed.error)}`);
    return undefined;
  }

  const pluginName = parsed.data.name;
  const extensionRaw = parsed.data.extensions?.[PROMI_NAMESPACE];
  // Check the declared API first: a plugin for a later API may use fields this Promi does not know,
  // and must be refused with the reason rather than loaded without its Promi extension.
  const declaredApi = isRecord(extensionRaw) ? extensionRaw.apiVersion : undefined;
  if (typeof declaredApi === "number" && Number.isInteger(declaredApi) && declaredApi >= 1) {
    const problem = pluginApiVersionProblem(declaredApi);
    if (problem) {
      onDiagnostic(`Agent Plugin ${pluginName} is invalid: ${problem}`);
      return undefined;
    }
  }
  const extension = readPromiExtension(extensionRaw, { pluginName, onDiagnostic, builtIn: options.builtIn });
  const openai = readOpenAiPresentation(pluginRoot, pluginName, parsed.data.extensions?.[OPENAI_NAMESPACE], onDiagnostic);
  const description = truncate(
    parsed.data.description ?? openai.shortDescription ?? `Portable Agent Plugin loaded from ${basename(pluginRoot)}.`,
    500,
  );
  const declared = extension.package;
  const alias = declared !== undefined && options.builtIn
    ? options.packageAliases?.[packageSourceString(declared)] : undefined;
  const packageSource = alias !== undefined
    ? typeof declared === "string" ? alias : { ...declared, source: alias }
    : readPackage(pluginRoot, pluginName, declared, onDiagnostic);
  const definition = promiDefinition(
    { id: pluginName, name: openai.displayName ?? humanize(pluginName), description, source },
    extension,
    packageSource,
  );

  let docsRoot: string | undefined;
  if (extension.docs) {
    try {
      const root = join(realpathSync(pluginRoot), extension.docs);
      readPluginDocumentation(`promi://plugin/${pluginName}/index.md`, () => root);
      docsRoot = root;
    } catch {
      onDiagnostic(`Agent Plugin ${pluginName} ignores invalid com.promi.docs: expected a contained, unlinked UTF-8 index.md`);
    }
  }
  const ui = readContributions(pluginRoot, pluginName, extension.contributions, definition.configuration, onDiagnostic);
  return {
    root: pluginRoot,
    ...(docsRoot ? { docsRoot } : {}),
    definition,
    ...(parsed.data.version !== undefined ? { version: parsed.data.version } : {}),
    skillPaths: readSkillPaths(pluginRoot, pluginName, onDiagnostic),
    hasMcpServers: existsSync(join(pluginRoot, "mcp.json")),
    mcpOverrides: readMcpOverrides(pluginRoot, pluginName, extension.mcp, onDiagnostic),
    ...(extension.dataVersion !== undefined ? { dataVersion: extension.dataVersion } : {}),
    ...ui,
    ...readStylesheet(pluginRoot, pluginName, extension.stylesheet, onDiagnostic),
  };
}
