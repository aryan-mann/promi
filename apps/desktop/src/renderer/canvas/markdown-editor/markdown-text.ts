/**
 * Pure text helpers for the Markdown file editor. Keep this module free of DOM and editor state so
 * the byte-preservation and syntax rules can be tested directly.
 */

const MAX_MATH_CHARS = 10_000;
const MAX_DISPLAY_MATH_LINES = 100;
const MAX_FRONTMATTER_LINES = 200;

export type MarkdownLineEndings = "lf" | "crlf" | "mixed";

/**
 * Classify line endings so the editor can reproduce the file exactly. Files that use only LF or only
 * CRLF are edited as ordinary lines and saved with that ending. Files that mix endings split only on
 * LF, which keeps every carriage return as an ordinary character instead of rewriting it.
 */
export function markdownLineEndings(content: string): MarkdownLineEndings {
  if (/\r(?!\n)/u.test(content)) return "mixed";
  if (!content.includes("\r\n")) return "lf";
  return /(?<!\r)\n/u.test(content) ? "mixed" : "crlf";
}

export interface TextRange {
  readonly from: number;
  readonly to: number;
}

export interface MathRange extends TextRange {
  readonly expression: string;
}

/** Locate YAML front matter that starts on the first line and closes with `---` or `...`. */
export function frontmatterRange(lines: readonly string[]): TextRange | undefined {
  if (stripLineEnd(lines[0] ?? "").trimEnd() !== "---") return undefined;
  let offset = (lines[0] ?? "").length + 1;
  const finalIndex = Math.min(lines.length, MAX_FRONTMATTER_LINES);
  for (let index = 1; index < finalIndex; index += 1) {
    const line = lines[index] ?? "";
    const marker = stripLineEnd(line).trimEnd();
    if (marker === "---" || marker === "...") return { from: 0, to: offset + line.length };
    offset += line.length + 1;
  }
  return undefined;
}

/**
 * Find `\(...\)` equations in one line using the same rules as chat Markdown: code spans are
 * skipped, escaped delimiters are ignored, and `$...$` is never treated as math.
 */
export function inlineMathRanges(line: string, offset = 0): MathRange[] {
  const ranges: MathRange[] = [];
  let index = 0;
  while (index < line.length) {
    if (line[index] === "`") {
      const openingLength = backtickRunLength(line, index);
      const closing = line.indexOf("`".repeat(openingLength), index + openingLength);
      if (closing < 0) return ranges;
      index = closing + openingLength;
      continue;
    }
    if (line.startsWith("\\(", index) && !isEscaped(line, index)) {
      const closing = findInlineClosing(line, index + 2);
      if (closing >= 0) {
        const expression = line.slice(index + 2, closing).trim();
        if (expression && expression.length <= MAX_MATH_CHARS) {
          ranges.push({ from: offset + index, to: offset + closing + 2, expression });
          index = closing + 2;
          continue;
        }
      }
    }
    index += 1;
  }
  return ranges;
}

/**
 * Find display equations delimited by `\[...\]` or `$$...$$`, either on one line or with the
 * delimiters on their own lines. `skipLine` excludes code blocks and front matter.
 */
export function displayMathRanges(
  lines: readonly string[],
  skipLine: (index: number) => boolean = () => false,
): MathRange[] {
  const ranges: MathRange[] = [];
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  for (let index = 0; index < lines.length; index += 1) {
    if (skipLine(index)) continue;
    const match = displayMathAt(lines, index, skipLine);
    if (!match) continue;
    const lastIndex = index + match.linesConsumed - 1;
    ranges.push({
      from: starts[index] ?? 0,
      to: (starts[lastIndex] ?? 0) + (lines[lastIndex] ?? "").length,
      expression: match.expression,
    });
    index = lastIndex;
  }
  return ranges;
}

const DISPLAY_DELIMITERS = [
  { opening: "\\[", closing: "\\]" },
  { opening: "$$", closing: "$$" },
] as const;

function displayMathAt(
  lines: readonly string[],
  index: number,
  skipLine: (index: number) => boolean,
): { readonly expression: string; readonly linesConsumed: number } | undefined {
  const first = stripLineEnd(lines[index] ?? "").trim();
  for (const delimiter of DISPLAY_DELIMITERS) {
    if (!first.startsWith(delimiter.opening)) continue;
    const afterOpening = first.slice(delimiter.opening.length);
    if (afterOpening.length >= delimiter.closing.length && afterOpening.endsWith(delimiter.closing)) {
      const expression = afterOpening.slice(0, -delimiter.closing.length).trim();
      if (validMath(expression)) return { expression, linesConsumed: 1 };
      continue;
    }
    if (afterOpening.trim()) continue;
    const body: string[] = [];
    let bodyLength = 0;
    const finalIndex = Math.min(lines.length, index + MAX_DISPLAY_MATH_LINES);
    for (let cursor = index + 1; cursor < finalIndex; cursor += 1) {
      if (skipLine(cursor)) break;
      const line = stripLineEnd(lines[cursor] ?? "");
      if (line.trim() === delimiter.closing) {
        const expression = body.join("\n").trim();
        if (validMath(expression)) return { expression, linesConsumed: cursor - index + 1 };
        break;
      }
      body.push(line);
      bodyLength += line.length + 1;
      if (bodyLength > MAX_MATH_CHARS) break;
    }
  }
  return undefined;
}

/**
 * Find chat-only markup such as `<promi:ui>...</promi:ui>` or `<promi:attachment ... />`. Files show
 * it as literal text, so nothing inside these ranges is rendered as Markdown either.
 */
export function chatMarkupRanges(text: string): TextRange[] {
  const ranges: TextRange[] = [];
  const opening = /<promi:([A-Za-z][\w-]*)\b/gu;
  let match: RegExpExecArray | null;
  while ((match = opening.exec(text))) {
    const from = match.index;
    const tagEnd = text.indexOf(">", opening.lastIndex);
    if (tagEnd < 0) {
      ranges.push({ from, to: text.length });
      break;
    }
    let to = tagEnd + 1;
    if (text[tagEnd - 1] !== "/") {
      const closing = `</promi:${match[1] ?? ""}>`;
      const closeIndex = text.indexOf(closing, to);
      if (closeIndex >= 0) to = closeIndex + closing.length;
    }
    ranges.push({ from, to });
    opening.lastIndex = to;
  }
  return ranges;
}

export function overlapsAny(ranges: readonly TextRange[], from: number, to: number): boolean {
  return ranges.some((range) => range.from < to && range.to > from);
}

export type MarkdownLinkTarget =
  | { readonly kind: "external"; readonly url: string }
  | { readonly kind: "local"; readonly path: string };

/**
 * Resolve a Markdown link or image destination relative to the document that contains it.
 * Only web and mail links leave the app; local destinations become absolute file paths.
 */
export function resolveMarkdownTarget(
  destination: string,
  documentPath: string,
): MarkdownLinkTarget | undefined {
  const href = destination.trim().replace(/^<(.*)>$/u, "$1");
  if (!href || href.startsWith("#")) return undefined;
  if (/^(?:https?:)?\/\//iu.test(href)) {
    return { kind: "external", url: href.startsWith("//") ? `https:${href}` : href };
  }
  if (/^mailto:/iu.test(href)) return { kind: "external", url: href };
  let path = href;
  if (/^file:/iu.test(path)) {
    const match = /^file:\/\/(?:localhost)?(\/[^?#]*)/iu.exec(path);
    if (!match?.[1]) return undefined;
    path = match[1];
  } else if (/^[a-z][a-z\d+.-]*:/iu.test(path)) {
    return undefined;
  }
  path = path.replace(/#L\d+(?:-L?\d+)?$/iu, "").replace(/[?#].*$/u, "");
  if (!path) return undefined;
  path = safeDecode(path);
  const absolute = path.startsWith("/") ? path : `${documentDirectory(documentPath)}/${path}`;
  return { kind: "local", path: normalizePath(absolute) };
}

export function toggledTaskMarker(marker: string): string | undefined {
  if (marker === "[ ]") return "[x]";
  if (marker === "[x]" || marker === "[X]") return "[ ]";
  return undefined;
}

/** Wrap or unwrap the selected text with an inline Markdown marker such as `**`. */
export function toggleInlineMarker(
  text: string,
  selection: TextRange,
  marker: string,
): { readonly from: number; readonly to: number; readonly insert: string; readonly anchor: number; readonly head: number } {
  const selected = text.slice(selection.from, selection.to);
  const before = text.slice(Math.max(0, selection.from - marker.length), selection.from);
  const after = text.slice(selection.to, selection.to + marker.length);
  if (before === marker && after === marker) {
    return {
      from: selection.from - marker.length,
      to: selection.to + marker.length,
      insert: selected,
      anchor: selection.from - marker.length,
      head: selection.to - marker.length,
    };
  }
  if (
    selected.length >= marker.length * 2
    && selected.startsWith(marker)
    && selected.endsWith(marker)
  ) {
    const inner = selected.slice(marker.length, -marker.length);
    return {
      from: selection.from,
      to: selection.to,
      insert: inner,
      anchor: selection.from,
      head: selection.from + inner.length,
    };
  }
  return {
    from: selection.from,
    to: selection.to,
    insert: `${marker}${selected}${marker}`,
    anchor: selection.from + marker.length,
    head: selection.to + marker.length,
  };
}

/** The smallest single replacement that turns `current` into `next`. */
export function minimalChange(
  current: string,
  next: string,
): { readonly from: number; readonly to: number; readonly insert: string } | undefined {
  if (current === next) return undefined;
  let prefix = 0;
  const shortest = Math.min(current.length, next.length);
  while (prefix < shortest && current.charCodeAt(prefix) === next.charCodeAt(prefix)) prefix += 1;
  let suffix = 0;
  while (
    suffix < shortest - prefix
    && current.charCodeAt(current.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  return { from: prefix, to: current.length - suffix, insert: next.slice(prefix, next.length - suffix) };
}

function documentDirectory(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : "";
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

function safeDecode(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function stripLineEnd(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function validMath(expression: string): boolean {
  return expression.length > 0 && expression.length <= MAX_MATH_CHARS;
}

function findInlineClosing(line: string, start: number): number {
  for (let index = start; index < line.length - 1; index += 1) {
    if (line.startsWith("\\)", index) && !isEscaped(line, index)) return index;
  }
  return -1;
}

function isEscaped(value: string, index: number): boolean {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function backtickRunLength(value: string, index: number): number {
  let cursor = index;
  while (value[cursor] === "`") cursor += 1;
  return cursor - index;
}
