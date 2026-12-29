import { resolve } from "node:path";

import { z } from "zod";
import {
  computerProviderDeclarationSchema,
  type ComputerProviderDeclaration,
  COMPOSER_ACTION_INPUTS,
  COMPOSER_ACTION_RESULTS,
  composerActionInputKindSchema,
  composerActionResultKindSchema,
  messageComponentSchema,
  validateMessageComponentTemplates,
} from "@promi/protocol";

import type { PluginDefinition } from "../definition.js";
import { contributionGeneration, messageUiDigest, readContributionEntry, readMessageComponentTemplate } from "./entries.js";
import { errorMessage, isRecord } from "./helpers.js";
import {
  composerActionContributionSchema,
  contributionSchema,
  messageContributionSchema,
  speechOutputContributionSchema,
} from "./schemas.js";
import type {
  AgentPluginComposerAction,
  AgentPluginContribution,
  AgentPluginMessageComponent,
  AgentPluginSpeechOutput,
  BuiltInContributions,
  DiscoveredAgentPlugin,
} from "./types.js";

export function readContributions(
  pluginRoot: string,
  pluginName: string,
  declared: readonly unknown[] = [],
  configuration: PluginDefinition["configuration"],
  onDiagnostic: (message: string) => void,
): Pick<DiscoveredAgentPlugin, "contributions" | "messageComponents" | "composerActions" | "speechOutputs" | "computerProviders"> {
  if (declared.length === 0) return { contributions: [], messageComponents: [], composerActions: [], speechOutputs: [] };
  const contributions: AgentPluginContribution[] = [];
  const messageComponents: AgentPluginMessageComponent[] = [];
  const composerActions: AgentPluginComposerAction[] = [];
  const speechOutputs: AgentPluginSpeechOutput[] = [];
  const computerProviders: ComputerProviderDeclaration[] = [];
  const ids = new Set<string>();
  let invalidMessageUi = false;
  for (const [index, raw] of declared.entries()) {
    if (isRecord(raw) && raw.kind === "computerProvider") {
      const parsed = computerProviderDeclarationSchema.safeParse(raw);
      if (!parsed.success || ids.has(parsed.data.id) || (parsed.data.enabledBy !== undefined
        && configuration?.schema.properties[parsed.data.enabledBy]?.type !== "boolean")) {
        onDiagnostic(`Agent Plugin ${pluginName} ignores invalid computerProvider contribution ${String(index + 1)}: check its contract, unique id and enabledBy setting`);
      } else {
        ids.add(parsed.data.id);
        computerProviders.push(parsed.data);
      }
      continue;
    }
    if (isRecord(raw) && raw.kind === "speechOutput") {
      const output = readSpeechOutput(raw, index, pluginName, ids, configuration, onDiagnostic);
      if (output) {
        ids.add(output.id);
        speechOutputs.push(output);
      }
      continue;
    }
    if (isRecord(raw) && raw.kind === "composerAction") {
      const action = readComposerAction(raw, index, pluginName, ids, configuration, onDiagnostic);
      if (action) {
        ids.add(action.id);
        composerActions.push(action);
      }
      continue;
    }
    if (isRecord(raw) && raw.kind === "messageComponent") {
      try {
        const contribution = messageContributionSchema.parse(raw);
        if (ids.has(contribution.id)) throw new Error(`duplicate contribution id ${contribution.id}`);
        ids.add(contribution.id);
        if (contribution.enabledBy !== undefined && configuration?.schema.properties[contribution.enabledBy]?.type !== "boolean") {
          throw new Error(`enabledBy ${contribution.enabledBy} is not a boolean setting in com.promi.configuration`);
        }
        const template = readMessageComponentTemplate(pluginRoot, contribution.entry);
        const validated = messageComponentSchema.parse({
          name: `${pluginName}:${contribution.id}`,
          description: contribution.description,
          contractVersion: contribution.contractVersion,
          props: contribution.props,
          children: contribution.children,
          template,
          generation: "pending",
        });
        const { generation: _generation, ...contract } = validated;
        messageComponents.push({
          component: { ...contract, generation: messageUiDigest(contract) },
          ...(contribution.enabledBy !== undefined ? { enabledBy: contribution.enabledBy } : {}),
        });
      } catch (error) {
        invalidMessageUi = true;
        onDiagnostic(`Agent Plugin ${pluginName} ignores invalid messageComponent contribution ${String(index + 1)}: ${errorMessage(error)}`);
      }
      continue;
    }
    const parsed = contributionSchema.safeParse(raw);
    if (!parsed.success) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores invalid contribution ${String(index + 1)}: ${z.prettifyError(parsed.error)}`);
      continue;
    }
    const contribution = parsed.data;
    if (ids.has(contribution.id)) {
      onDiagnostic(messageComponents.some(({ component }) => component.name === `${pluginName}:${contribution.id}`)
        ? `Agent Plugin ${pluginName} ignores contribution ${contribution.id}: duplicate messageComponent id`
        : `Agent Plugin ${pluginName} ignores duplicate contribution id ${contribution.id}`);
      continue;
    }
    if (contribution.enabledBy !== undefined && configuration?.schema.properties[contribution.enabledBy]?.type !== "boolean") {
      onDiagnostic(
        `Agent Plugin ${pluginName} ignores contribution ${contribution.id}: enabledBy ${contribution.enabledBy} is not a boolean setting in com.promi.configuration`,
      );
      continue;
    }
    const entryPath = resolve(pluginRoot, contribution.entry);
    const content = readContributionEntry(pluginRoot, entryPath);
    if (!Buffer.isBuffer(content)) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores contribution ${contribution.id}: ${content.problem}`);
      continue;
    }
    const common = {
      id: contribution.id,
      title: contribution.title,
      permissions: contribution.permissions ?? { capabilities: ["scripts", "file.read", "file.save"], reason: "Run this interactive page and read or save its bound file." },
      entryPath,
      generation: contributionGeneration(content),
      ...(contribution.enabledBy !== undefined ? { enabledBy: contribution.enabledBy } : {}),
    };
    ids.add(contribution.id);
    contributions.push(contribution.kind === "fileViewer"
      ? { ...common, kind: "fileViewer", fileSuffixes: contribution.fileSuffixes.map((suffix) => suffix.toLowerCase()) }
      : contribution.kind === "threadPanel"
        ? {
            ...common, kind: "threadPanel", file: contribution.file, tools: [...new Set(contribution.tools ?? [])],
            ...(contribution.references ? { references: contribution.references } : {}),
          }
        : contribution.kind === "chatSurface" ? { ...common, kind: "chatSurface" }
          : { ...common, kind: "sidebarEntry", file: contribution.file });
  }
  if (!invalidMessageUi) {
    try {
      validateMessageComponentTemplates(messageComponents.map(({ component }) => component));
    } catch (error) {
      invalidMessageUi = true;
      onDiagnostic(`Agent Plugin ${pluginName} ignores its contributions to message UI: ${errorMessage(error)}`);
    }
  }
  return { contributions, messageComponents: invalidMessageUi ? [] : messageComponents, composerActions, speechOutputs, computerProviders };
}

function readSpeechOutput(
  raw: Record<string, unknown>,
  index: number,
  pluginName: string,
  ids: ReadonlySet<string>,
  configuration: PluginDefinition["configuration"],
  onDiagnostic: (message: string) => void,
): AgentPluginSpeechOutput | undefined {
  const parsed = speechOutputContributionSchema.safeParse(raw);
  if (!parsed.success) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores invalid speechOutput contribution ${String(index + 1)}: ${z.prettifyError(parsed.error)}`);
    return undefined;
  }
  const output = parsed.data;
  if (ids.has(output.id)) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores duplicate contribution id ${output.id}`);
    return undefined;
  }
  if (output.enabledBy !== undefined && configuration?.schema.properties[output.enabledBy]?.type !== "boolean") {
    onDiagnostic(`Agent Plugin ${pluginName} ignores contribution ${output.id}: enabledBy ${output.enabledBy} is not a boolean setting in com.promi.configuration`);
    return undefined;
  }
  if (output.setup && (!output.enabledBy || configuration?.schema.properties[output.enabledBy]?.type !== "boolean")) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores contribution ${output.id}: setup requires an enabledBy boolean setting`);
    return undefined;
  }
  return {
    id: output.id,
    ...(output.setup ? { setup: output.setup } : {}),
    label: output.label,
    tool: output.tool,
    ...(output.description !== undefined ? { description: output.description } : {}),
    ...(output.enabledBy !== undefined ? { enabledBy: output.enabledBy } : {}),
  };
}

/**
 * Contributions of one of Promi's built-in plugins. They have no plugin folder, so they can
 * declare only composer actions and speech outputs, which are backed by their own hidden tools;
 * anything else is a mistake in Promi itself.
 */
export function readBuiltInContributions(
  pluginName: string,
  declared: readonly unknown[],
  configuration: PluginDefinition["configuration"],
  onDiagnostic: (message: string) => void,
): BuiltInContributions {
  const composerActions: AgentPluginComposerAction[] = [];
  const speechOutputs: AgentPluginSpeechOutput[] = [];
  const ids = new Set<string>();
  for (const [index, raw] of declared.entries()) {
    if (isRecord(raw) && raw.kind === "composerAction") {
      const action = readComposerAction(raw, index, pluginName, ids, configuration, onDiagnostic);
      if (action) {
        ids.add(action.id);
        composerActions.push(action);
      }
    } else if (isRecord(raw) && raw.kind === "speechOutput") {
      const output = readSpeechOutput(raw, index, pluginName, ids, configuration, onDiagnostic);
      if (output) {
        ids.add(output.id);
        speechOutputs.push(output);
      }
    } else {
      onDiagnostic(`Built-in plugin ${pluginName} ignores contribution ${index + 1}: built-in plugins may only contribute composerAction or speechOutput`);
    }
  }
  return { composerActions, speechOutputs };
}

function readComposerAction(
  raw: Record<string, unknown>,
  index: number,
  pluginName: string,
  ids: ReadonlySet<string>,
  configuration: PluginDefinition["configuration"],
  onDiagnostic: (message: string) => void,
): AgentPluginComposerAction | undefined {
  const name = typeof raw.id === "string" ? raw.id : String(index + 1);
  if ("page" in raw) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores composerAction ${name}: page actions are not supported yet; use tool`);
    return undefined;
  }
  const parsed = composerActionContributionSchema.safeParse(raw);
  if (!parsed.success) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores invalid composerAction contribution ${String(index + 1)}: ${z.prettifyError(parsed.error)}`);
    return undefined;
  }
  const action = parsed.data;
  const input = composerActionInputKindSchema.safeParse(action.input);
  if (!input.success) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores composerAction ${action.id}: unknown input "${action.input}" (Promi supports ${COMPOSER_ACTION_INPUTS.join(", ")})`);
    return undefined;
  }
  const result = composerActionResultKindSchema.safeParse(action.result);
  if (!result.success) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores composerAction ${action.id}: unknown result "${action.result}" (Promi supports ${COMPOSER_ACTION_RESULTS.join(", ")})`);
    return undefined;
  }
  if (ids.has(action.id)) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores duplicate contribution id ${action.id}`);
    return undefined;
  }
  if (action.enabledBy !== undefined && configuration?.schema.properties[action.enabledBy]?.type !== "boolean") {
    onDiagnostic(`Agent Plugin ${pluginName} ignores contribution ${action.id}: enabledBy ${action.enabledBy} is not a boolean setting in com.promi.configuration`);
    return undefined;
  }
  if (action.accept && input.data !== "file" && input.data !== "image") {
    onDiagnostic(`Agent Plugin ${pluginName} composerAction ${action.id} ignores accept: only file and image actions pick files`);
  }
  if (action.languages && input.data !== "audio") {
    onDiagnostic(`Agent Plugin ${pluginName} composerAction ${action.id} ignores languages: only audio actions record speech`);
  }
  return {
    id: action.id,
    label: action.label,
    input: input.data,
    tool: action.tool,
    result: result.data,
    ...(action.description !== undefined ? { description: action.description } : {}),
    ...(action.icon !== undefined ? { icon: action.icon } : {}),
    ...(action.accept && (input.data === "file" || input.data === "image") ? { accept: [...new Set(action.accept)] } : {}),
    ...(action.languages && input.data === "audio" ? { languages: [...new Set(action.languages)] } : {}),
    ...(action.enabledBy !== undefined ? { enabledBy: action.enabledBy } : {}),
  };
}
