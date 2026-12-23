import { displayPath } from "../display-path.js";
import {
  fileName,
  integerValue,
  parentDirectoryName,
  pathValue,
  recordValue,
  searchTerm,
  stringValue,
} from "./helpers.js";
import type { ToolActivityStatus, ToolPresentation, ToolResultPresentation } from "./types.js";

export const fileContentToolPresentations: readonly ToolPresentation[] = [
  {
    id: "file-read",
    matches: (toolName) => toolName === "read" || toolName === "promi_read",
    shortDescription: (input) => fileReadDescription(input),
    longDescription: (input) => fileReadDescription(input),
    pluralizedDescription: (count) => `Read ${count} files`,
  },
  {
    id: "file-write",
    matches: (toolName) => toolName === "write" || toolName === "promi_write",
    shortDescription: (input) => `Written to ${fileName(pathValue(input))}`,
    longDescription: (input) => `Written to ${fileName(pathValue(input))}`,
    pluralizedDescription: (count) => `Written to ${count} files`,
  },
  {
    id: "file-edit",
    matches: (toolName) => toolName === "edit" || toolName === "promi_edit",
    shortDescription: (input, result) => fileEditDescription(input, result),
    longDescription: (input, result) => fileEditDescription(input, result),
    pluralizedDescription: (count) => `Edited ${count} files`,
  },
];

export const trustedDirectoryToolPresentations: readonly ToolPresentation[] = [
  {
    id: "trusted-directories",
    matches: (toolName) => toolName === "trusted_directories",
    shortDescription: () => "Checked trusted directories",
    longDescription: () => "Checked trusted directories",
    pluralizedDescription: () => "Checked trusted directories",
  },
  {
    id: "modify-trusted-directories",
    matches: (toolName) => toolName === "modify_trusted",
    shortDescription: (_input, result, status) =>
      trustedMutationDescription(result, status),
    longDescription: (_input, result, status) =>
      trustedMutationDescription(result, status),
    pluralizedDescription: (count) => `Updated trusted directories ${count} times`,
  },
];

export const fileSearchToolPresentations: readonly ToolPresentation[] = [
  {
    id: "directory-list",
    matches: (toolName) => toolName === "ls" || toolName === "promi_ls",
    shortDescription: (input) => `Checked inside ${displayPath(pathValue(input))}`,
    longDescription: (input) => `Checked inside ${displayPath(pathValue(input))}`,
    pluralizedDescription: (count) => `Checked ${count} directories`,
  },
  {
    id: "file-find",
    matches: (toolName) => toolName === "find" || toolName === "promi_find",
    shortDescription: (input) => findDescription(input),
    longDescription: (input) => findDescription(input),
    pluralizedDescription: (count) => `Searched for files ${count} times`,
  },
  {
    id: "file-grep",
    matches: (toolName) => toolName === "grep" || toolName === "promi_grep",
    shortDescription: (input) => grepDescription(input),
    longDescription: (input) => {
      const pattern = searchTerm(input);
      const path = displayPath(pathValue(input));
      return pattern
        ? `Searched files under ${path} for “${pattern}”`
        : `Searched files under ${path}`;
    },
    pluralizedDescription: (count) => `Searched files ${count} times`,
  },
];

function trustedMutationDescription(
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  if (status === "in-progress") return "Updating trusted directories";
  if (status === "error") {
    return "Couldn't update trusted directories";
  }
  const text = result?.content.find((part) => part.type === "text")?.text ?? "";
  if (
    text.includes("declined the trust change") ||
    text.includes("No trusted-directory changes were needed")
  ) return "Trusted directories unchanged";
  return "Updated trusted directories";
}

function findDescription(input: Readonly<Record<string, unknown>>): string {
  const term = searchTerm(input);
  return term ? `Searched for “${term}”` : "Searched for files";
}

function grepDescription(input: Readonly<Record<string, unknown>>): string {
  const term = searchTerm(input);
  return term ? `Searched files for “${term}”` : "Searched files";
}

function fileReadDescription(input: Readonly<Record<string, unknown>>): string {
  const path = pathValue(input);
  const name = fileName(path);
  if (name.toLocaleLowerCase() === "skill.md") {
    return `Read skill ${parentDirectoryName(path)}`;
  }
  const offset = integerValue(input.offset);
  const limit = integerValue(input.limit);
  if (offset === undefined && limit === undefined) return `Read ${name}`;
  if (limit === undefined) return `Read ${name}:${String(offset ?? 1)}`;
  return `Read ${name}:${String(offset ?? 1)}/${String(limit)}`;
}

function fileEditDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
): string {
  const description = `Edited ${fileName(pathValue(input))}`;
  const stats = editLineStats(result);
  return stats
    ? `${description} (+${String(stats.added)}/-${String(stats.removed)})`
    : description;
}

function editLineStats(
  result: ToolResultPresentation | undefined,
): { added: number; removed: number } | undefined {
  const details = recordValue(result?.details);
  const target = recordValue(details.target);
  const diff = stringValue(details.diff) || stringValue(target.diff);
  if (!diff) return undefined;
  const lines = diff.split("\n");
  const added = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
  const removed = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
  return added > 0 || removed > 0 ? { added, removed } : undefined;
}
