import { stringValue, toolPayload } from "./helpers.js";
import type { ToolActivityStatus, ToolPresentation, ToolResultPresentation } from "./types.js";

export const desktopToolPresentations: readonly ToolPresentation[] = [
  {
    id: "herdr",
    matches: (toolName) => toolName === "herdr",
    shortDescription: () => "Managed background process",
    longDescription: () => "Managed background process",
    pluralizedDescription: (count) => `Managed background processes ${count} times`,
  },
  {
    id: "desktop-context",
    matches: (toolName) => toolName === "desktop" || toolName === "electron_get_desktop_context",
    groupKey: (input) => stringValue(input.kind) || "context",
    shortDescription: desktopDescription,
    longDescription: desktopDescription,
    pluralizedDescription: (count, activities) => {
      const kind = stringValue(activities[0]?.input.kind) || "context";
      const labels: Readonly<Record<string, string>> = { context: "Checked the desktop app", notify: "Sent notifications", reveal: "Showed items in Finder", open: "Opened items", copy: "Copied text" };
      return `${labels[kind] ?? "Used the desktop app"} ${count} times`;
    },
  },
];

export const shellToolPresentation: ToolPresentation = {
  id: "shell",
  matches: (toolName) => toolName === "bash",
  shortDescription: (input) => stringValue(input.usage) || "Ran a command",
  longDescription: (input) => stringValue(input.usage) || "Ran a shell command",
  pluralizedDescription: (count) => `Ran ${count} commands`,
};

function desktopDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const kind = stringValue(input.kind) || "context";
  const name = (value: unknown) => { const text = stringValue(value); return text.split("/").filter(Boolean).pop() ?? text; };
  if (kind === "notify") return status === "error" ? "Couldn't send a notification" : `Sent a notification: ${stringValue(input.title)}`;
  if (kind === "reveal") return status === "error" ? "Couldn't show it in Finder" : `Showed ${name(input.path)} in Finder`;
  if (kind === "copy") return status === "error" ? "Couldn't copy text" : "Copied text to your clipboard";
  if (kind === "open") {
    const target = stringValue(input.target), label = /^https:/iu.test(target) ? target.replace(/^https:\/\//iu, "") : name(target);
    if (status === "in-progress") return `Asking to open ${label}`;
    if (status === "error") return `Couldn't open ${label}`;
    return toolPayload(result).declined === true ? `You didn't open ${label}` : `Opened ${label}`;
  }
  return "Checked the desktop app";
}
