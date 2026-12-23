const MAX_PREVIEW_LENGTH = 180;

/**
 * A short plain-text glimpse of the About you notes for the collapsed Personalization row: YAML front
 * matter, headings and Markdown emphasis are dropped, and the first meaningful lines are joined.
 */
export function personalizationPreview(content: string): string {
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, "");
  const text = body
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#") && !/^[-*_]{3,}$/u.test(line))
    .map((line) => line
      .replace(/^(?:[-*+]|\d+\.)\s+/u, "")
      .replace(/\*\*|__|`/gu, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1"))
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
  if (text.length <= MAX_PREVIEW_LENGTH) return text;
  return `${text.slice(0, MAX_PREVIEW_LENGTH).replace(/\s+\S*$/u, "")}…`;
}
