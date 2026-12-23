import { memo, type ComponentProps } from "react";
import { highlightCode, normalizeCodeLanguage } from "../code-highlighting.js";
import katex from "katex";

const MAX_MATH_CHARS = 10_000;
const MAX_MATH_LINES = 100;
const INLINE_MATH_MARKER = "\uE000promi-math:";
const RENDER_CACHE_LIMIT = 256;

const mathCache = new Map<string, string>();
const codeHighlightCache = new Map<string, string>();

function lruGet(cache: Map<string, string>, key: string): string | undefined {
  const hit = cache.get(key);
  if (hit === undefined) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function lruSet(cache: Map<string, string>, key: string, value: string): string {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= RENDER_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
  return value;
}

/** Highlight code with a bounded LRU cache so completed fenced blocks skip highlight.js on streaming deltas. */
export function highlightCodeCached(value: string, language = "plaintext"): string {
  const normalized = normalizeCodeLanguage(language);
  const key = `${normalized}\0${value}`;
  const cached = lruGet(codeHighlightCache, key);
  if (cached !== undefined) return cached;
  return lruSet(codeHighlightCache, key, highlightCode(value, normalized));
}

type MathDelimiter = Readonly<{
  opening: string;
  closing: string;
}>;

const DISPLAY_DELIMITERS: readonly MathDelimiter[] = [
  { opening: "\\[", closing: "\\]" },
  { opening: "$$", closing: "$$" },
];

/** Normalize complete, bounded display equations for remark-math; never touch fenced code. */
export function prepareDisplayMath(source: string): string {
  const lines = source.split("\n");
  const result: string[] = [];
  let fence: string | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const run = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (run && run[0] === fence[0] && run.length >= fence.length) fence = undefined;
      result.push(line);
      continue;
    }
    if (run) { fence = run; result.push(line); continue; }
    const expression = DISPLAY_DELIMITERS.map((delimiter) => displayExpression(lines, index, delimiter)).find(Boolean);
    if (expression) {
      result.push("$$", expression.value, "$$");
      index += expression.linesConsumed - 1;
    } else result.push(line);
  }
  return result.join("\n");
}

export const MarkdownMath = memo(function MarkdownMath({ expression = "" }: { readonly expression?: string }) {
  return (
    <div
      className="markdown-math markdown-math-display"
      role="math"
      aria-label={expression}
      dangerouslySetInnerHTML={{ __html: renderMath(expression, true) }}
    />
  );
});

const MarkdownInlineMath = memo(function MarkdownInlineMath({ expression }: { readonly expression: string }) {
  return (
    <span
      className="markdown-math markdown-math-inline"
      role="math"
      aria-label={expression}
      dangerouslySetInnerHTML={{ __html: renderMath(expression, false) }}
    />
  );
});

/** Render encoded `\\(...\\)` spans while leaving ordinary Markdown code untouched. */
export const MarkdownCode = memo(function MarkdownCode({ children, className, ...props }: ComponentProps<"code">) {
  const value = typeof children === "string" ? children : "";
  if (className?.split(/\s/u).includes("math-display")) {
    const expression = value.trim();
    return expression.length <= MAX_MATH_CHARS && expression.split("\n").length <= MAX_MATH_LINES
      ? <MarkdownMath expression={expression} /> : <code>{children}</code>;
  }
  const expression = className?.split(/\s/u).includes("math-inline") && value.length <= MAX_MATH_CHARS ? value : inlineMathExpression(value);
  if (expression !== undefined) {
    return <MarkdownInlineMath expression={expression} />;
  }
  const language = /(?:^|\s)language-([^\s]+)/u.exec(className ?? "")?.[1];
  if (language) {
    const normalized = normalizeCodeLanguage(language);
    return <code {...props} className={className} data-lang={normalized} dangerouslySetInnerHTML={{ __html: highlightCodeCached(value, normalized) }} />;
  }
  return <code {...props} className={className}>{children}</code>;
});

/**
 * Protect inline equations from Markdown's backslash escaping by encoding them as private inline
 * code spans. Fenced and inline code remain byte-for-byte unchanged, and `$...$` is never parsed.
 */
export function prepareInlineMath(source: string): string {
  let fence: { readonly character: string; readonly length: number } | undefined;
  return source.split(/(\r?\n)/u).map((part) => {
    if (part === "\n" || part === "\r\n") return part;
    const fenceRun = /^ {0,3}(`{3,}|~{3,})/u.exec(part)?.[1];
    if (fence) {
      if (fenceRun?.[0] === fence.character && fenceRun.length >= fence.length) fence = undefined;
      return part;
    }
    if (fenceRun) {
      fence = { character: fenceRun[0] ?? "`", length: fenceRun.length };
      return part;
    }
    return prepareInlineMathLine(part);
  }).join("");
}

function prepareInlineMathLine(line: string): string {
  let result = "";
  let index = 0;
  while (index < line.length) {
    if (line[index] === "`") {
      const openingLength = backtickRunLength(line, index);
      const closing = line.indexOf("`".repeat(openingLength), index + openingLength);
      if (closing < 0) return result + line.slice(index);
      const end = closing + openingLength;
      result += line.slice(index, end);
      index = end;
      continue;
    }
    if (line.startsWith("\\(", index) && !isEscaped(line, index)) {
      const closing = findInlineClosing(line, index + 2);
      if (closing >= 0) {
        const expression = line.slice(index + 2, closing).trim();
        if (expression && expression.length <= MAX_MATH_CHARS) {
          result += `\`${INLINE_MATH_MARKER}${encodeURIComponent(expression)}\``;
          index = closing + 2;
          continue;
        }
      }
    }
    result += line[index] ?? "";
    index += 1;
  }
  return result;
}

function inlineMathExpression(value: string): string | undefined {
  if (!value.startsWith(INLINE_MATH_MARKER)) return undefined;
  try {
    const expression = decodeURIComponent(value.slice(INLINE_MATH_MARKER.length));
    return expression && expression.length <= MAX_MATH_CHARS ? expression : undefined;
  } catch {
    return undefined;
  }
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

/** Render one bounded equation with KaTeX's safe settings. Returns HTML that KaTeX escaped. */
export function renderMath(expression: string, displayMode: boolean): string {
  const key = `${displayMode ? "D" : "I"}\0${expression}`;
  const cached = lruGet(mathCache, key);
  if (cached !== undefined) return cached;
  return lruSet(mathCache, key, katex.renderToString(expression, {
    displayMode,
    throwOnError: false,
    trust: false,
    maxExpand: 1_000,
    maxSize: 20,
    output: "htmlAndMathml",
  }));
}

function displayExpression(
  lines: readonly string[],
  index: number,
  delimiter: MathDelimiter,
): { readonly value: string; readonly linesConsumed: number } | undefined {
  const first = (lines[index] ?? "").trim();
  if (!first.startsWith(delimiter.opening)) return undefined;

  const afterOpening = first.slice(delimiter.opening.length);
  const sameLineClosing = afterOpening.endsWith(delimiter.closing)
    ? afterOpening.length - delimiter.closing.length
    : -1;
  if (sameLineClosing >= 0) {
    const value = afterOpening.slice(0, sameLineClosing).trim();
    return validExpression(value, 1) ? { value, linesConsumed: 1 } : undefined;
  }
  if (afterOpening.trim()) return undefined;

  const body: string[] = [];
  const finalIndex = Math.min(lines.length, index + MAX_MATH_LINES);
  let bodyLength = 0;
  for (let cursor = index + 1; cursor < finalIndex; cursor += 1) {
    if ((lines[cursor] ?? "").trim() === delimiter.closing) {
      const value = body.join("\n").trim();
      const linesConsumed = cursor - index + 1;
      return validExpression(value, linesConsumed) ? { value, linesConsumed } : undefined;
    }
    const line = lines[cursor] ?? "";
    body.push(line);
    bodyLength += line.length + 1;
    if (bodyLength > MAX_MATH_CHARS) return undefined;
  }
  return undefined;
}

function validExpression(value: string, linesConsumed: number): boolean {
  return value.length > 0 && value.length <= MAX_MATH_CHARS && linesConsumed <= MAX_MATH_LINES;
}
