import { appToolPresentations } from "./app-tools.js";
import { automationToolPresentations } from "./automation-tools.js";
import { chatToolPresentations, notifyToolPresentation } from "./chat-tools.js";
import { discoveryToolPresentations, temporaryToolsPresentation } from "./discovery-tools.js";
import {
  fileContentToolPresentations,
  fileSearchToolPresentations,
  trustedDirectoryToolPresentations,
} from "./file-tools.js";
import { mcpToolPresentations } from "./mcp-tools.js";
import { resultForPresentation, toolResultSummary } from "./normalize.js";
import {
  descriptionForStatus,
  joinMatchingDescriptions,
  summarizeDescriptions,
  toolActivitiesStatus,
} from "./phrasing.js";
import { cancelToolPresentation, schedulingToolPresentations } from "./scheduling-tools.js";
import { subagentToolPresentations } from "./subagent-tools.js";
import { desktopToolPresentations, shellToolPresentation } from "./system-tools.js";
import { niceToolName } from "./tool-names.js";
import type {
  NormalizedToolActivity,
  ToolActivityPresentation,
  ToolActivityStatus,
  ToolPresentation,
  ToolResultPresentation,
} from "./types.js";
import { uiToolPresentations } from "./ui-tools.js";
import { webToolPresentations } from "./web-tools.js";

// The first matching presentation wins, so this order is part of the presentation contract.
const presentations: ToolPresentation[] = [
  ...automationToolPresentations,
  ...chatToolPresentations,
  ...subagentToolPresentations,
  ...discoveryToolPresentations,
  ...mcpToolPresentations,
  notifyToolPresentation,
  cancelToolPresentation,
  temporaryToolsPresentation,
  ...uiToolPresentations,
  ...fileContentToolPresentations,
  ...webToolPresentations,
  ...appToolPresentations,
  ...desktopToolPresentations,
  ...trustedDirectoryToolPresentations,
  ...fileSearchToolPresentations,
  shellToolPresentation,
  ...schedulingToolPresentations,
];

/** Register product-specific copy without changing transcript folding or rendering code. */
export function registerToolPresentation(presentation: ToolPresentation): () => void {
  presentations.unshift(presentation);
  return () => {
    const index = presentations.indexOf(presentation);
    if (index >= 0) presentations.splice(index, 1);
  };
}

/** Build one readable sentence while retaining long descriptions for expanded details. */
export function presentToolActivities(
  input: readonly NormalizedToolActivity[],
): ToolActivityPresentation {
  const groups = new Map<
    string,
    { presentation: ToolPresentation; activities: NormalizedToolActivity[] }
  >();
  for (const activity of input) {
    const presentation = presentationFor(activity.toolName);
    const result = resultForPresentation(activity);
    const baseKey = presentation.id === "fallback"
      ? `${presentation.id}:${activity.toolName}`
      : `${presentation.id}:${presentation.groupKey?.(activity.input, result) ?? "default"}`;
    const key = `${baseKey}:${activity.status}`;
    const group = groups.get(key);
    if (group) group.activities.push(activity);
    else groups.set(key, { presentation, activities: [activity] });
  }

  const grouped = [...groups.values()];
  const descriptions = grouped.map(({ presentation, activities }) => {
    const describe = (activity: NormalizedToolActivity) => activity.usageHint ?? descriptionForStatus(
      presentation.shortDescription(activity.input, resultForPresentation(activity), activity.status),
      activity.status,
    );
    const [first, second] = activities;
    if (first && activities.length === 1) return describe(first);
    if (first && second && grouped.length === 1 && activities.length === 2) {
      return joinMatchingDescriptions(describe(first), describe(second));
    }
    return descriptionForStatus(
      presentation.pluralizedDescription(activities.length, activities),
      toolActivitiesStatus(activities),
    );
  });
  const status = toolActivitiesStatus(input);

  return {
    summary: summarizeDescriptions(descriptions),
    status,
    activities: input.map((activity) => {
      const presentation = presentationFor(activity.toolName);
      return {
        activity,
        longDescription: activity.usageHint ?? descriptionForStatus(
          presentation.longDescription(
            activity.input,
            resultForPresentation(activity),
            activity.status,
          ),
          activity.status,
        ),
      };
    }),
  };
}

function presentationFor(toolName: string): ToolPresentation {
  return presentations.find((presentation) => presentation.matches(toolName)) ?? fallbackPresentation(toolName);
}

function fallbackPresentation(toolName: string): ToolPresentation {
  const readable = niceToolName(toolName);
  const describe = (_input: unknown, result: ToolResultPresentation | undefined, status: ToolActivityStatus) =>
    (status === "complete" ? toolResultSummary(result) : undefined) ?? readable;
  return {
    id: "fallback",
    matches: (candidate) => candidate === toolName,
    shortDescription: describe,
    longDescription: describe,
    pluralizedDescription: (count) => `${readable} (${count} calls)`,
  };
}
