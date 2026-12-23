import { arrayLength, isRecord, stringValue } from "./helpers.js";
import type { ToolPresentation, ToolResultPresentation } from "./types.js";

export const webToolPresentations: readonly ToolPresentation[] = [
  {
    id: "web-read",
    matches: (toolName) =>
      toolName === "web_tools_read" ||
      toolName === "web_read" ||
      (/web/.test(toolName) && /read/.test(toolName)),
    shortDescription: () => "Searched a website",
    longDescription: (input) => `Read the website at ${stringValue(input.url) || "the requested URL"}`,
    pluralizedDescription: (count) => `Searched ${count} ${count === 1 ? "website" : "websites"}`,
  },
  {
    id: "web-search",
    matches: (toolName) =>
      toolName === "web_search" ||
      toolName === "web_tools_search" ||
      (/web/.test(toolName) && /search/.test(toolName)),
    shortDescription: (input, result) => {
      const resultCount = resultItemCount(result);
      if (resultCount > 1) return `Searched ${resultCount} websites`;
      const query = stringValue(input.query);
      return query ? `Searched the web for “${query}”` : "Searched the web";
    },
    longDescription: (input) => {
      const query = stringValue(input.query);
      return query ? `Searched the web for “${query}”` : "Searched the web";
    },
    pluralizedDescription: (_count, activities) => {
      const resultCount = activities.reduce(
        (total, activity) => total + Math.max(1, resultItemCount(activity.result)),
        0,
      );
      return `Searched ${resultCount} ${resultCount === 1 ? "website" : "websites"}`;
    },
  },
  {
    id: "url-context",
    matches: (toolName) => toolName === "url_context",
    shortDescription: (input) => urlContextDescription(input),
    longDescription: (input) => urlContextDescription(input),
    pluralizedDescription: (count) => `Read URL context ${count} times`,
  },
  {
    id: "read-url",
    matches: (toolName) => toolName === "read_url",
    shortDescription: (input) => readUrlDescription(input),
    longDescription: (input) => readUrlDescription(input),
    pluralizedDescription: (count) => `Read ${count} web pages`,
  },
];

function urlContextDescription(input: Readonly<Record<string, unknown>>): string {
  const count = arrayLength(input.urls);
  if (count > 0) return `Read ${String(count)} ${count === 1 ? "URL" : "URLs"}`;
  return "Read URL context";
}

function readUrlDescription(input: Readonly<Record<string, unknown>>): string {
  const raw = stringValue(input.url);
  let host = "";
  try { host = new URL(raw).hostname.replace(/^www\./, ""); } catch { /* not a URL */ }
  return host ? `Read a page on ${host}` : "Read a web page";
}

function resultItemCount(result: ToolResultPresentation | undefined): number {
  const text = result?.content.find((part) => part.type === "text")?.text;
  if (!text) return 0;
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.length;
    if (!isRecord(parsed)) return 0;
    for (const key of ["results", "documents", "items"]) {
      if (Array.isArray(parsed[key])) return parsed[key].length;
    }
  } catch {
    return 0;
  }
  return 0;
}
