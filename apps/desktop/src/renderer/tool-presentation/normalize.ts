import { recordValue, stringValue } from "./helpers.js";
import { mcpActivityStatus } from "./mcp-tools.js";
import type {
  NormalizedToolActivity,
  RawToolActivity,
  ToolActivityStatus,
  ToolResultPresentation,
} from "./types.js";

/** Longest tool-supplied summary shown before it is shortened. */
const MAX_TOOL_RESULT_SUMMARY = 120;

export function normalizeToolActivity(raw: RawToolActivity): NormalizedToolActivity {
  const rawInput = recordValue(raw.input);
  const gatewayTool = raw.toolName === "call_tools" ? recordValue(rawInput.tool) : {};
  const gatewayToolName = stringValue(gatewayTool.name);
  const toolName = gatewayToolName || raw.toolName;
  const input = gatewayToolName ? recordValue(rawInput.parameters) : rawInput;
  // Prefer a target's own usage to the outer gateway hint. Neither changes
  // the arguments shown on expansion or the status derived from the result.
  const usageHint = (stringValue(input.usage) || stringValue(raw.usageHint) || stringValue(rawInput.usage))
    .replace(/\s+/gu, " ").slice(0, 240);
  const mcpResultFailed = (toolName === "mcp" || toolName === "mcpScript")
    && mcpActivityStatus(raw.result, "complete") === "error";
  const status: ToolActivityStatus =
    mcpResultFailed ||
    raw.result?.isError ||
    raw.result?.status === "error" ||
    raw.result?.status === "aborted" ||
    raw.assistantStatus === "error" ||
    raw.assistantStatus === "aborted"
      ? "error"
      : raw.result
        ? "complete"
        : "in-progress";
  return {
    id: raw.id,
    toolName,
    input,
    ...(raw.result ? { result: raw.result } : {}),
    status,
    sourceToolName: raw.toolName,
    ...(usageHint ? { usageHint } : {}),
  };
}

/** Read canonical target details without discarding the raw gateway result used for debugging. */
export function normalizedToolResultDetails(
  activity: NormalizedToolActivity,
): unknown {
  if (activity.sourceToolName !== "call_tools") return activity.result?.details;
  const gatewayDetails = recordValue(activity.result?.details);
  return Object.hasOwn(gatewayDetails, "target")
    ? gatewayDetails.target
    : activity.result?.details;
}

export function resultForPresentation(
  activity: NormalizedToolActivity,
): ToolResultPresentation | undefined {
  const result = activity.result;
  if (!result) return undefined;
  const details = normalizedToolResultDetails(activity);
  return details === result.details ? result : { ...result, details };
}

export function formatToolInvocation(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
): string {
  return `${toolName}(${JSON.stringify(input, null, 2)})`;
}

/**
 * The one-line summary a tool put in its result (`details["promi.presentation"].summary`), so a
 * plugin's calls read well without Promi knowing the plugin. Tools without one keep their name.
 */
export function toolResultSummary(result: ToolResultPresentation | undefined): string | undefined {
  const presentation = recordValue(recordValue(result?.details)["promi.presentation"]);
  const summary = stringValue(presentation.summary).replace(/\s+/g, " ");
  if (!summary) return undefined;
  return summary.length > MAX_TOOL_RESULT_SUMMARY ? `${summary.slice(0, MAX_TOOL_RESULT_SUMMARY - 1)}…` : summary;
}
