import { recordValue, stringValue } from "./helpers.js";
import { niceToolName } from "./tool-names.js";
import type { ToolActivityStatus, ToolPresentation, ToolResultPresentation } from "./types.js";

export const mcpToolPresentations: readonly ToolPresentation[] = [
  {
    id: "mcp",
    matches: (toolName) => toolName === "mcp",
    groupKey: (input) => mcpActivityGroupKey(input),
    shortDescription: (input, result, status) =>
      mcpActivityShortDescription(input, result, status),
    longDescription: (input, result, status) =>
      mcpActivityDescription(input, result, status),
    pluralizedDescription: (count, activities) => {
      const first = activities[0];
      return first
        ? `${mcpActivityShortDescription(first.input, first.result, first.status)} ${count} times`
        : "Used MCP";
    },
  },
  {
    id: "mcp-script",
    matches: (toolName) => toolName === "mcpScript",
    groupKey: (_input, result) => mcpActivityStatus(
      result,
      result ? "complete" : "in-progress",
    ),
    shortDescription: (input, result, status) =>
      mcpScriptActivityDescription(input, result, status),
    longDescription: (input, result, status) =>
      mcpScriptActivityDescription(input, result, status),
    pluralizedDescription: (count, activities) => {
      const first = activities[0];
      const status = first
        ? mcpActivityStatus(first.result, first.status)
        : "complete";
      if (status === "in-progress") return `Running ${count} MCP scripts`;
      if (status === "error") return `Couldn't run ${count} MCP scripts`;
      return `Ran ${count} MCP scripts`;
    },
  },
  {
    id: "codemode",
    matches: (toolName) => toolName === "codemode",
    shortDescription: (input, result, status) =>
      stringValue(input.usage) || codemodeDescription(result, status),
    longDescription: (input, result, status) =>
      stringValue(input.usage) || codemodeDescription(result, status),
    pluralizedDescription: (count, activities) => {
      const status = activities[0]?.status ?? "complete";
      if (status === "in-progress") return `Running ${count} scripts`;
      return `Ran ${count} scripts`;
    },
  },
];

function mcpActivityGroupKey(input: Readonly<Record<string, unknown>>): string {
  const action = stringValue(input.action);
  if (action) return `action:${action}`;
  const tool = stringValue(input.tool);
  if (tool) return `tool:${tool}`;
  if (stringValue(input.connect)) return "connect";
  const describe = stringValue(input.describe);
  if (describe) return `describe:${describe}`;
  if (stringValue(input.instructions)) return "instructions";
  if (Object.hasOwn(input, "search")) return `search:${stringValue(input.search)}`;
  if (stringValue(input.server)) return "server";
  return "status";
}

export function mcpActivityStatus(
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): ToolActivityStatus {
  const details = recordValue(result?.details);
  const target = recordValue(details.target);
  return stringValue(details.error) || stringValue(target.error) ? "error" : status;
}

/** Without a usage phrase, Pi's codemode result details (the script's nested tool calls) describe it. */
function codemodeDescription(
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const calls = recordValue(result?.details).calls;
  const count = Array.isArray(calls) ? calls.length : 0;
  const tools = count === 1 ? "1 tool" : `${count} tools`;
  if (status === "in-progress") return count ? `Running a script (${tools} so far)` : "Running a script";
  if (status === "error") return count ? `Script failed after calling ${tools}` : "Script failed";
  return count ? `Ran a script that called ${tools}` : "Ran a script";
}

function mcpScriptActivityDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const usage = stringValue(input.usage);
  if (usage) return usage;

  const effectiveStatus = mcpActivityStatus(result, status);
  if (effectiveStatus === "in-progress") return "Running MCP script";
  if (effectiveStatus === "error") return "Couldn't run MCP script";
  return "Ran MCP script";
}

function mcpActivityShortDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  return mcpActivityDescription(input, result, status);
}

function mcpActivityDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const effectiveStatus = mcpActivityStatus(result, status);
  const describe = (
    inProgress: string,
    complete: string,
    error: string,
  ): string => effectiveStatus === "in-progress"
    ? inProgress
    : effectiveStatus === "error"
      ? error
      : complete;
  const server = stringValue(input.server);
  const action = stringValue(input.action);

  if (action === "ui-messages") {
    return describe(
      "Checking MCP app messages",
      "Checked MCP app messages",
      "Couldn't check MCP app messages",
    );
  }
  if (action === "auth-start") {
    return describe(
      "Starting MCP server sign-in",
      "Started MCP server sign-in",
      "Couldn't start MCP server sign-in",
    );
  }
  if (action === "auth-complete") {
    return describe(
      "Completing MCP server sign-in",
      "Completed MCP server sign-in",
      "Couldn't complete MCP server sign-in",
    );
  }
  if (action) {
    return describe(
      `Running MCP action ${action}`,
      `Ran MCP action ${action}`,
      `Couldn't run MCP action ${action}`,
    );
  }

  const tool = stringValue(input.tool);
  if (tool) {
    const displayName = mcpToolDisplayName(input, result);
    if (!displayName) {
      return describe(
        "Calling MCP tool",
        "Called MCP tool",
        "Couldn't call MCP tool",
      );
    }
    return describe(
      `Calling ${displayName}`,
      `Called ${displayName}`,
      `Couldn't call ${displayName}`,
    );
  }

  const connect = stringValue(input.connect);
  if (connect) {
    return describe(
      "Connecting to MCP server",
      "Connected to MCP server",
      "Couldn't connect to MCP server",
    );
  }

  const describedTool = stringValue(input.describe);
  if (describedTool) {
    return describe(
      `Reading MCP tool ${describedTool}`,
      `Read MCP tool ${describedTool}`,
      `Couldn't read MCP tool ${describedTool}`,
    );
  }

  const instructions = stringValue(input.instructions);
  if (instructions) {
    return describe(
      "Reading MCP server instructions",
      "Read MCP server instructions",
      "Couldn't read MCP server instructions",
    );
  }

  if (Object.hasOwn(input, "search")) {
    const query = stringValue(input.search);
    const target = query ? ` for “${query}”` : "";
    return describe(
      `Searching MCP tools${target}`,
      `Searched MCP tools${target}`,
      `Couldn't search MCP tools${target}`,
    );
  }

  if (server) {
    return describe(
      "Listing MCP server tools",
      "Listed MCP server tools",
      "Couldn't list MCP server tools",
    );
  }

  return describe(
    "Checking MCP status",
    "Checked MCP status",
    "Couldn't check MCP status",
  );
}

function mcpToolDisplayName(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
): string {
  const details = recordValue(result?.details);
  const target = recordValue(details.target);
  const resolved = Object.keys(target).length > 0 ? target : details;
  const title = stringValue(resolved.title).trim();
  if (title) return title;
  const originalName = stringValue(resolved.tool);
  if (originalName) return niceToolName(originalName);
  const requestedName = stringValue(input.tool);
  if (!requestedName) return "";
  return niceToolName(requestedName.split("__").at(-1) || requestedName);
}
