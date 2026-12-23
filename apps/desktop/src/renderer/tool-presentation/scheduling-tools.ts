import { integerValue, recordValue, stringValue, toolPayload } from "./helpers.js";
import type { ToolPresentation, ToolResultPresentation } from "./types.js";

export const cancelToolPresentation: ToolPresentation = {
  id: "cancel",
  matches: (toolName) => toolName === "cancel",
  shortDescription: (input, result) => cancelDescription(input, result),
  longDescription: (input, result) => cancelDescription(input, result),
  pluralizedDescription: (count) => `Cancelled ${count} pending returns`,
};

export const schedulingToolPresentations: readonly ToolPresentation[] = [
  {
    id: "schedule",
    matches: (toolName) => toolName === "schedule",
    groupKey: (input) => stringValue(input.kind) || "unknown",
    shortDescription: (input, result) => scheduleDescription(input, result),
    longDescription: (input, result) => scheduleDescription(input, result),
    pluralizedDescription: (count, activities) => activities[0]?.input.kind === "cancel" ? `Cancelled ${count} scheduled returns` : `Scheduled ${count} returns`,
  },
  {
    id: "wait",
    matches: (toolName) => toolName === "wait",
    shortDescription: (input, result) => waitDescription(input, result),
    longDescription: (input, result) => waitDescription(input, result),
    pluralizedDescription: (count) => `Waited ${count} times`,
  },
];

function cancelDescription(input: Readonly<Record<string, unknown>>, result: ToolResultPresentation | undefined): string {
  const id = stringValue(input.id);
  const work = id.startsWith("deferred_wait:") ? "scheduled return" : "pending work";
  return toolPayload(result).cancelled === false ? `Didn't cancel ${work}` : `Cancelled ${work}`;
}

function scheduleDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
): string {
  if (input.kind === "list") return "Listed scheduled returns";
  if (input.kind === "cancel") return toolPayload(result).cancelled === false ? "Didn't cancel the scheduled return" : "Cancelled a scheduled return";
  const title = stringValue(input.title).trim().slice(0, 80);
  if (input.kind === "until") return title ? `Will check back until: ${title}` : "Scheduled a check-in";
  const repeating = integerValue(input.every_seconds) !== undefined;
  const what = repeating ? "a repeating return" : "a return";
  return title ? `Scheduled ${what}: ${title}` : `Scheduled ${what} to this chat`;
}

function waitDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
): string {
  if (input.kind === "seconds") {
    const seconds = integerValue(input.seconds);
    if (seconds === undefined) return "Waited";
    return `Waited for ${String(seconds)} ${seconds === 1 ? "second" : "seconds"}`;
  }
  if (input.kind === "deferred") {
    const details = toolPayload(result);
    if (details.status === "cancelled") return "Scheduled return cancelled";
    return integerValue(input.everySeconds) === undefined
      ? "Scheduled a return to this chat"
      : "Scheduled a repeating return to this chat";
  }
  if (input.kind === "list") return "Listed scheduled returns";
  if (input.kind === "subagents") {
    const inputIds = Array.isArray(input.ids) ? input.ids : [];
    const details = recordValue(result?.details);
    const resultIds = Array.isArray(details.ids) ? details.ids : [];
    const count = inputIds.length || resultIds.length;
    if (input.mode === "any") {
      return count > 0
        ? `Waited for any of ${String(count)} subagents`
        : "Waited for any active subagent";
    }
    if (count > 0) {
      return `Waited for ${String(count)} ${count === 1 ? "subagent" : "subagents"}`;
    }
    return "Waited for active subagents";
  }
  return "Waited";
}
