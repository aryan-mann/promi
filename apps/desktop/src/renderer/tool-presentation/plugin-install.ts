import { stringValue, toolPayload } from "./helpers.js";
import { resultForPresentation } from "./normalize.js";
import type { NormalizedToolActivity, ToolActivityStatus, ToolPresentation, ToolResultPresentation } from "./types.js";

// The tool result records consent, not the later publication. Even historical approvals
// cannot be promoted to success based on the plugin's current state.
function change(plugin: string, result: ToolResultPresentation | undefined, status: ToolActivityStatus) {
  if (status === "in-progress") return { indicator: "working", label: `Reviewing ${plugin}` } as const;
  if (status === "error") return { indicator: "error", label: `Couldn’t confirm the change to ${plugin}` } as const;
  const payload = toolPayload(result);
  if (payload.status === "declined" || payload.message === "The user declined the settings change.") {
    return { indicator: "stopped", label: `Didn’t change ${plugin}` } as const;
  }
  if (payload.status === "approved" && payload.plugin === plugin) {
    return { indicator: "pending", label: `Approved ${plugin} · pending` } as const;
  }
  return { indicator: "notice", label: `Check the result for ${plugin}` } as const;
}

export function pluginSettingChange(input: NormalizedToolActivity["input"], result: ToolResultPresentation | undefined, status: ToolActivityStatus) {
  const key = stringValue(input.key);
  if (input.kind === "update" && key.startsWith("plugin.")) return change(key.slice("plugin.".length), result, status);
}

function localChange(input: NormalizedToolActivity["input"], result: ToolResultPresentation | undefined, status: ToolActivityStatus) {
  if (["activate", "rollback", "restore", "remove"].includes(stringValue(input.kind))) {
    return change(stringValue(input.plugin) || "the plugin", result, status);
  }
}

export function pluginInstallIndicator(activity: NormalizedToolActivity) {
  const describe = activity.toolName === "plugins" ? localChange : activity.toolName === "settings" ? pluginSettingChange : undefined;
  return describe?.(activity.input, resultForPresentation(activity), activity.status)?.indicator;
}

const describePlugin: ToolPresentation["shortDescription"] = (input, result, status) => {
  const mutation = localChange(input, result, status);
  if (mutation) return mutation.label;
  if (status === "error") return "Plugin request failed";
  if (input.kind === "prepare") return status === "complete" ? "Prepared a plugin for review" : "Checking a plugin";
  if (input.kind === "scaffold") return status === "complete" ? "Created a plugin folder" : "Creating a plugin folder";
  return status === "complete" ? "Checked plugins" : "Checking plugins";
};

export const pluginToolPresentation: ToolPresentation = {
  id: "plugins",
  matches: name => name === "plugins",
  groupKey: (input, result) => `${stringValue(input.kind)}:${stringValue(input.plugin)}:${stringValue(toolPayload(result).status)}`,
  shortDescription: describePlugin,
  longDescription: describePlugin,
  pluralizedDescription: (count, activities) => {
    const first = activities[0];
    return first ? `${describePlugin(first.input, resultForPresentation(first), first.status)} (${count})` : "Checked plugins";
  },
};
