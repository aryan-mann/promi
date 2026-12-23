import type { ToolResultPresentation } from "./tool-presentation.js";

type ResultPart = ToolResultPresentation["content"][number];

export interface ScriptResultSection {
  readonly label: string;
  readonly part: ResultPart;
}

export interface ScriptResultLayout {
  /** Pi codemode's "Script completed / Wall time … / Output:" lead, as one short line. */
  readonly summary?: string;
  readonly sections: readonly ScriptResultSection[];
}

const SCRIPT_HEADER = /^Script (?:completed|failed)\n/;

/**
 * Splits a script tool's result into one section per output block. A block is named after the
 * nested tool whose result it is exactly (Pi codemode's `details.outputTools`, aligned with the
 * blocks after the header); any other block is named by its position, 1, 2, 3.
 */
export function scriptResultLayout(result: ToolResultPresentation): ScriptResultLayout {
  const [first, ...rest] = result.content;
  const hasHeader = first?.type === "text" && SCRIPT_HEADER.test(first.text ?? "");
  const parts = hasHeader ? rest : result.content;
  const details = result.details as { outputTools?: unknown } | undefined;
  const tools = Array.isArray(details?.outputTools) && details.outputTools.length === parts.length
    ? details.outputTools as unknown[]
    : undefined;
  const names = parts.map((_, index) => {
    const tool = tools?.[index];
    return typeof tool === "string" && tool.trim() ? tool.trim() : undefined;
  });
  const totals = new Map<string, number>();
  for (const name of names) if (name) totals.set(name, (totals.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const sections = parts.map((part, index) => {
    const name = names[index];
    if (!name) return { label: String(index + 1), part };
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return { label: (totals.get(name) ?? 0) > 1 ? `${name} (${String(count)})` : name, part };
  });
  const summary = hasHeader
    ? (first.text ?? "").split("\n").map((line) => line.trim()).filter((line) => line && line !== "Output:").join(" · ")
    : undefined;
  return summary ? { summary, sections } : { sections };
}
