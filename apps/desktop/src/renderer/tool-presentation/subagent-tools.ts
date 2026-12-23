import { recordValue, stringValue } from "./helpers.js";
import type { ToolActivityStatus, ToolPresentation, ToolResultPresentation } from "./types.js";

export const subagentToolPresentations: readonly ToolPresentation[] = [
  {
    id: "subagents",
    matches: (toolName) => toolName === "subagents",
    groupKey: (input) => `${stringValue(input.kind)}:${stringValue(input.id)}`,
    shortDescription: (input, result, status) => subagentsDescription(input, result, status),
    longDescription: (input, result, status) => subagentsDescription(input, result, status),
    pluralizedDescription: (count, activities) => {
      const kind = stringValue(activities[0]?.input.kind);
      if (kind === "start") return `Started ${count} subagents`;
      if (kind === "result") return `Checked on subagents ${count} times`;
      return `Managed subagents ${count} times`;
    },
  },
  {
    id: "subagent-list",
    matches: (toolName) => toolName === "subagent_list",
    shortDescription: () => "Listed available subagents",
    longDescription: () => "Listed available subagents",
    pluralizedDescription: (count) => `Listed available subagents ${count} times`,
  },
  {
    id: "subagent-call",
    matches: (toolName) => toolName === "subagent_call",
    groupKey: (input, result) => subagentCallId(input, result) || "unknown",
    shortDescription: (input, result, status) =>
      subagentCallDescription(input, result, status),
    longDescription: (input, result, status) =>
      subagentCallDescription(input, result, status),
    pluralizedDescription: (count) => `Started ${count} new subagents`,
  },
  {
    id: "subagent-steer",
    matches: (toolName) => toolName === "subagent_steer",
    groupKey: (input) => stringValue(input.agent_id) || "unknown",
    shortDescription: (input) => `Sent a message to ${subagentReference(input)}`,
    longDescription: (input) => `Sent a message to ${subagentReference(input)}`,
    pluralizedDescription: (count, activities) =>
      `Sent ${count} messages to ${subagentReference(activities[0]?.input ?? {})}`,
  },
  {
    id: "subagent-check-result",
    matches: (toolName) => toolName === "subagent_check_result",
    groupKey: (input) => stringValue(input.agent_id) || "unknown",
    shortDescription: (input) => `Checked what ${subagentReference(input)} is doing`,
    longDescription: (input) => `Checked what ${subagentReference(input)} is doing`,
    pluralizedDescription: (count, activities) =>
      `Checked what ${subagentReference(activities[0]?.input ?? {})} is doing ${count} times`,
  },
];

function subagentCallDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const id = subagentCallId(input, result);
  const reference = id ? ` called ${id}` : "";
  if (input.resume) {
    if (status === "in-progress") return `Resuming subagent${reference}`;
    if (status === "error") return `Couldn't resume subagent${reference}`;
    return `Resumed subagent${reference}`;
  }
  if (status === "in-progress") return `Starting new subagent${reference}`;
  if (status === "error") return `Couldn't start new subagent${reference}`;
  return `Started new subagent${reference}`;
}

function subagentsDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const kind = stringValue(input.kind);
  const name = stringValue(input.id) || stringValue(recordValue(result?.details).id);
  const helper = name ? `subagent ${name}` : "a subagent";
  const label = stringValue(input.description) || stringValue(input.agent);
  if (kind === "start") {
    const what = label ? ` (${label})` : "";
    return status === "in-progress" ? `Starting ${helper}${what}` : status === "error" ? `Couldn't start ${helper}` : `Started ${helper}${what}`;
  }
  if (kind === "result") return `Checked on ${helper}`;
  if (kind === "message") return status === "error" ? `Couldn't message ${helper}` : input.queue === true ? `Queued a message for ${helper}` : `Sent a message to ${helper}`;
  if (kind === "stop") return status === "error" ? `Couldn't stop ${helper}` : `Stopped ${helper}`;
  return "Looked at available subagents";
}

function subagentCallId(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
): string {
  return stringValue(recordValue(result?.details).agentId) || stringValue(input.id) || stringValue(input.resume);
}

function subagentReference(input: Readonly<Record<string, unknown>>): string {
  const id = stringValue(input.agent_id);
  return id ? `subagent ${id}` : "a subagent";
}
