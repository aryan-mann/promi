import { stringValue } from "./helpers.js";
import type { ToolPresentation } from "./types.js";

export const discoveryToolPresentations: readonly ToolPresentation[] = [
  {
    id: "search-tools",
    matches: (toolName) => toolName === "search_tools",
    shortDescription: () => "Searched tools",
    longDescription: () => "Searched tools",
    pluralizedDescription: (count) => `Searched tools ${count} times`,
  },
  {
    id: "read-tools",
    matches: (toolName) => toolName === "read_tools",
    shortDescription: (input) => readToolsDescription(input),
    longDescription: (input) => readToolsDescription(input),
    pluralizedDescription: (_count, activities) =>
      toolDefinitionCountDescription(
        activities.reduce((total, activity) => total + readToolCount(activity.input), 0),
      ),
  },
];

export const temporaryToolsPresentation: ToolPresentation = {
  id: "temporary-tools",
  matches: (toolName) => toolName === "temporary_tools",
  groupKey: (input) => stringValue(input.op) || "unknown",
  shortDescription: (input) => temporaryToolsDescription(input),
  longDescription: (input) => temporaryToolsDescription(input),
  pluralizedDescription: (count, activities) => `${temporaryToolsDescription(activities[0]?.input ?? {})} ${count} times`,
};

function readToolsDescription(input: Readonly<Record<string, unknown>>): string {
  return toolDefinitionCountDescription(readToolCount(input));
}

function readToolCount(input: Readonly<Record<string, unknown>>): number {
  return Array.isArray(input.tools) ? input.tools.length : 0;
}

function toolDefinitionCountDescription(count: number): string {
  if (count === 1) return "Read a tool definition";
  if (count > 1) return `Read ${String(count)} tool definitions`;
  return "Read tool definitions";
}

function temporaryToolsDescription(input: Readonly<Record<string, unknown>>): string {
  const name = stringValue(input.name).slice(0, 64);
  const reference = name ? `temporary tool ${name}` : "temporary tools";
  switch (input.op) {
    case "start": return `Started ${reference}`;
    case "stop": return `Stopped ${reference}`;
    case "restart": return `Restarted ${reference}`;
    case "call": return `Called ${stringValue(input.tool).slice(0, 64) || "a tool"} on ${reference}`;
    default: return name ? `Listed tools on ${reference}` : "Listed temporary tools";
  }
}
