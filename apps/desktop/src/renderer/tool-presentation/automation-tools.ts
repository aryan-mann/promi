import { MAX_SEARCH_TERM_LENGTH, recordValue, stringValue, toolPayload } from "./helpers.js";
import type { ToolActivityStatus, ToolPresentation, ToolResultPresentation } from "./types.js";

export const automationToolPresentations: readonly ToolPresentation[] = [
  {
    id: "automations",
    matches: (toolName) => toolName === "automations",
    groupKey: (input, result) => `${stringValue(input.kind) || "list"}:${toolPayload(result).written === false || toolPayload(result).triggered === false ? "declined" : "done"}`,
    shortDescription: (input, result, status) => automationsDescription(input, result, status),
    longDescription: (input, result, status) => automationsDescription(input, result, status),
    pluralizedDescription: (count, activities) => {
      const first = activities[0], kind = first?.input.kind;
      if (toolPayload(first?.result).written === false || toolPayload(first?.result).triggered === false) return `${String(count)} automation requests declined`;
      if (kind === "run") return `Ran ${String(count)} automations`;
      if (kind === "create" || kind === "update" || kind === "delete") return `${kind === "create" ? "Created" : kind === "delete" ? "Deleted" : "Updated"} ${String(count)} automations`;
      return `Read automations ${String(count)} times`;
    },
  },
  {
    id: "automations-read",
    matches: (toolName) => toolName === "automations_read",
    groupKey: (input) => stringValue(input.kind) || "list",
    shortDescription: (input) => input.kind === "history" ? "Read automation runs" : input.kind === "list" && !stringValue(input.query).trim() ? "Read automations" : automationsReadDescription(input),
    longDescription: (input) => automationsReadDescription(input),
    pluralizedDescription: (count) => `Read automations ${count} times`,
  },
  {
    id: "automations-write",
    matches: (toolName) => toolName === "automations_write",
    groupKey: (input, result) => `${stringValue(input.kind) || "unknown"}:${toolPayload(result).written === false ? "unchanged" : "changed"}`,
    shortDescription: (input, result, status) => automationWriteDescription(input, result, status),
    longDescription: (input, result, status) => automationWriteDescription(input, result, status),
    pluralizedDescription: (count, activities) => {
      if (toolPayload(activities[0]?.result).written === false) return `${String(count)} automation changes declined`;
      const kind = activities[0]?.input.kind;
      const verb = kind === "create" ? "Created" : kind === "delete" ? "Deleted" : "Updated";
      return `${verb} ${String(count)} automations`;
    },
  },
  {
    id: "automations-trigger",
    matches: (toolName) => toolName === "automations_trigger",
    groupKey: (input) => stringValue(input.id) || "unknown",
    shortDescription: (input, result, status) =>
      automationTriggerDescription(input, result, status),
    longDescription: (input, result, status) =>
      automationTriggerDescription(input, result, status),
    pluralizedDescription: (count) => `Triggered ${count} automations`,
  },
];

function automationTriggerDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const details = recordValue(result?.details);
  const name = stringValue(details.automationName);
  const id = stringValue(input.id);
  const reference = name || (id ? `automation ${id.slice(-6)}` : "automation");
  if (status === "in-progress") return `Confirming ${reference}`;
  if (status === "error") return `Couldn't trigger ${reference}`;
  if (details.triggered === false) return `Didn't trigger ${reference}`;
  return `Triggered ${reference}`;
}

function automationWriteDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const action = input.kind === "create" ? "create" : input.kind === "delete" ? "delete" : "update";
  if (status === "in-progress") return `Confirming ${action} automation`;
  if (status === "error") return `Couldn't ${action} automation`;
  if (toolPayload(result).written === false) return "Automation unchanged";
  return `${action === "create" ? "Created" : action === "delete" ? "Deleted" : "Updated"} automation`;
}

/** The merged automations tool reuses the per-operation wording of the three tools it replaced. */
function automationsDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  if (input.kind === "run") return automationTriggerDescription(input, result, status);
  if (input.kind === "create" || input.kind === "update" || input.kind === "delete") return automationWriteDescription(input, result, status);
  if (input.kind === "history") return "Read automation runs";
  if (input.kind === "list" && !stringValue(input.query).trim()) return "Read automations";
  return automationsReadDescription(input.kind === "read" ? { ...input, kind: "definition" } : input);
}

function automationsReadDescription(input: Readonly<Record<string, unknown>>): string {
  if (input.kind === "definition") return "Read a saved automation definition";
  if (input.kind === "history") return "Read automation run history";
  const query = stringValue(input.query).trim();
  return query ? `Searched automations for “${query.slice(0, MAX_SEARCH_TERM_LENGTH)}”` : "Listed saved automations";
}
