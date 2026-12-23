import type { ToolResultPresentation } from "./types.js";

export const MAX_SEARCH_TERM_LENGTH = 30;

/** Some first-party tools return structured details; others put the JSON only in text. */
export function toolPayload(result: ToolResultPresentation | undefined): Readonly<Record<string, unknown>> {
  const details = recordValue(result?.details);
  if (Object.keys(details).length > 0) return details;
  const text = result?.content.find((part) => part.type === "text")?.text ?? "";
  if (text.length > 100_000 || !text.trimStart().startsWith("{")) return {};
  try { return recordValue(JSON.parse(text)); } catch { return {}; }
}

export function searchTerm(input: Readonly<Record<string, unknown>>): string {
  const value = stringValue(input.pattern) || stringValue(input.query)
    || (Array.isArray(input.patterns) ? input.patterns.filter((item): item is string => typeof item === "string").join(", ") : "");
  if (value.length <= MAX_SEARCH_TERM_LENGTH) return value;
  return `${value.slice(0, MAX_SEARCH_TERM_LENGTH - 3)}...`;
}

export function pathValue(input: Readonly<Record<string, unknown>> | undefined): string {
  if (!input) return "the requested path";
  return (
    stringValue(input.path) ||
    stringValue(input.file) ||
    stringValue(input.filePath) ||
    "the requested path"
  );
}

export function fileName(path: string): string {
  const parts = pathParts(path);
  return parts.at(-1) || path;
}

export function parentDirectoryName(path: string): string {
  return pathParts(path).at(-2) || "skill";
}

function pathParts(path: string): string[] {
  return path.replaceAll("\\", "/").split("/").filter(Boolean);
}

export function arrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

export function recordValue(value: unknown): Readonly<Record<string, unknown>> {
  return isRecord(value) ? value : {};
}

export function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function integerValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
