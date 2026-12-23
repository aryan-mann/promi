import type { UiToolInput } from "@promi/protocol";
import { displayPath } from "../display-path.js";
import { fileName, recordValue, stringValue } from "./helpers.js";
import type { ToolPresentation } from "./types.js";

export function uiActivityTitle(input: UiToolInput): string {
  if (input.title) return input.title.trim();
  if ("questions" in input) return "Questions";
  return input.interactive ? "Interactive HTML" : "HTML preview";
}

export const uiToolPresentations: readonly ToolPresentation[] = [
  {
    id: "inline-ui",
    matches: (toolName) => toolName === "ui" || toolName === "ask_questions",
    groupKey: (input) => stringValue(input.kind) || (stringValue(input.file) ? "file" : "html"),
    shortDescription: (input) => inlineUiDescription(input),
    longDescription: (input) => inlineUiDescription(input),
    pluralizedDescription: (count) => `Showed ${count} inline views`,
  },
  {
    id: "present-item",
    matches: (toolName) => toolName === "present_item" || toolName === "present",
    shortDescription: (input) => presentedItemDescription(input),
    longDescription: (input) => presentedItemDescription(input),
    pluralizedDescription: (count) => `Presented ${count} items`,
  },
];

function presentedItemDescription(input: Readonly<Record<string, unknown>>): string {
  const path = stringValue(input.path);
  if (path) return input.kind === "review" ? `Presented local review for ${displayPath(path)}` : `Showed ${fileName(path)}`;
  const config = recordValue(input.config);
  if (input.kind === "file") {
    const path = stringValue(config.path);
    return path ? `Showed ${fileName(path)}` : "Showed a file";
  }
  if (input.kind === "local_review") {
    const repoPath = stringValue(config.repoPath);
    return repoPath
      ? `Presented local review for ${displayPath(repoPath)}`
      : "Presented a local review";
  }
  return "Presented an item";
}

function inlineUiDescription(input: Readonly<Record<string, unknown>>): string {
  const title = stringValue(input.title).trim();
  const subject = input.kind === "questions" || Array.isArray(input.questions) ? "questions" : stringValue(input.file) ? "an inline file" : "inline HTML";
  return title ? `Showed ${subject}: ${title.slice(0, 120)}` : `Showed ${subject}`;
}
