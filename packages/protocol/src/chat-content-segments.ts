export interface XmlContentAttribute {
  readonly name: string;
  readonly value: string;
}

export interface XmlContentBlock {
  readonly tagName: string;
  readonly attributes: readonly XmlContentAttribute[];
  readonly body: string;
  readonly raw: string;
}

export type ChatContentSegment =
  | { readonly kind: "markdown"; readonly source: string }
  | { readonly kind: "xml"; readonly block: XmlContentBlock };

interface SourceLine {
  readonly start: number;
  readonly end: number;
  readonly fullEnd: number;
  readonly content: string;
}

interface OpeningTag {
  readonly tagName: string;
  readonly attributes: readonly XmlContentAttribute[];
  readonly bodyPrefix?: string;
  readonly inlineBody?: string;
  readonly selfClosing: boolean;
}

interface Fence {
  readonly marker: "`" | "~";
  readonly length: number;
}

// CommonMark treats these as HTML blocks or inline HTML. Leave them with the Markdown renderer.
const HTML_TAGS = new Set([
  "address", "article", "aside", "base", "basefont", "blockquote", "body", "br", "button",
  "caption", "center", "col", "colgroup", "dd", "details", "dialog", "dir", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "frame", "frameset", "h1", "h2", "h3",
  "h4", "h5", "h6", "head", "header", "hr", "html", "iframe", "legend", "li", "link", "main",
  "menu", "menuitem", "nav", "noframes", "ol", "optgroup", "option", "p", "param", "search",
  "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "title", "tr", "track",
  "ul", "a", "abbr", "acronym", "applet", "area", "audio", "b", "bdi", "bdo", "bgsound",
  "big", "blink", "canvas", "cite", "code", "data", "datalist", "del", "dfn", "em", "embed",
  "font", "hgroup", "i", "img", "input", "ins", "kbd", "label", "map", "mark", "marquee",
  "math", "meter", "nobr", "noembed", "noscript", "object", "output", "picture", "plaintext",
  "portal", "pre", "progress", "q", "rb", "rp", "rt", "rtc", "ruby", "s", "samp", "script",
  "select", "slot", "small", "source", "span", "strike", "strong", "style", "sub", "sup", "svg",
  "template", "textarea", "time", "tt", "u", "var", "video", "wbr", "xmp",
]);

/**
 * Split only complete, standalone top-level XML-like elements out of chat Markdown.
 *
 * The envelope is deliberately conservative: the opening wrapper must begin a line and the closing
 * wrapper must own its line (or the entire element must own one line), standard HTML tags stay in
 * Markdown, and wrappers inside fenced code are ignored. The body remains opaque because registered
 * blocks such as `<promi:skill>` intentionally contain Markdown rather than XML.
 */
export function segmentChatContent(source: string): readonly ChatContentSegment[] {
  const lines = sourceLines(source);
  const segments: ChatContentSegment[] = [];
  let markdownStart = 0;
  let fence: Fence | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;

    const nextFence = updatedFence(line.content, fence);
    if (nextFence !== fence) {
      fence = nextFence;
      continue;
    }
    if (fence) continue;

    const opening = parseOpeningLine(line.content);
    if (!opening) continue;

    let blockEnd = line.end;
    let body = opening.inlineBody ?? "";
    if (!opening.selfClosing && opening.inlineBody === undefined) {
      const closing = findClosingLine(lines, index + 1, opening.tagName);
      if (!closing) continue;
      const closingLine = lines[closing.index];
      if (!closingLine) continue;
      body = opening.bodyPrefix === undefined
        ? source.slice(line.fullEnd, closingLine.start)
        : opening.bodyPrefix + source.slice(line.end, closingLine.start);
      if (opening.tagName === "quick-message") {
        body += closingLine.content.slice(0, closingLine.content.lastIndexOf("</quick-message>"));
      }
      blockEnd = closingLine.end;
      index = closing.index;
    }

    if (line.start > markdownStart) {
      segments.push({ kind: "markdown", source: source.slice(markdownStart, line.start) });
    }
    segments.push({
      kind: "xml",
      block: {
        tagName: opening.tagName,
        attributes: opening.attributes,
        body,
        raw: source.slice(line.start, blockEnd),
      },
    });
    markdownStart = blockEnd;
  }

  if (markdownStart < source.length) {
    segments.push({ kind: "markdown", source: source.slice(markdownStart) });
  }
  if (segments.length === 0) return [{ kind: "markdown", source }];
  return segments;
}

/** Cards own their surface only when no visible Markdown surrounds them. */
export function isXmlOnlyContent(source: string): boolean {
  const segments = segmentChatContent(source);
  return segments.some((segment) => segment.kind === "xml")
    && segments.every((segment) => segment.kind === "xml" || segment.source.trim().length === 0);
}

function sourceLines(source: string): readonly SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  while (start < source.length) {
    const newline = source.indexOf("\n", start);
    const fullEnd = newline === -1 ? source.length : newline + 1;
    const rawEnd = newline === -1 ? source.length : newline;
    const end = rawEnd > start && source[rawEnd - 1] === "\r" ? rawEnd - 1 : rawEnd;
    lines.push({ start, end, fullEnd, content: source.slice(start, end) });
    start = fullEnd;
  }
  if (source.length === 0) lines.push({ start: 0, end: 0, fullEnd: 0, content: "" });
  return lines;
}

function parseOpeningLine(line: string): OpeningTag | undefined {
  const indentation = /^ */.exec(line)?.[0].length ?? 0;
  if (indentation > 3 || line[indentation] === "\t") return undefined;
  const trimmed = line.trim();
  if (!trimmed.startsWith("<") || trimmed.startsWith("</") || trimmed.startsWith("<!") || trimmed.startsWith("<?")) {
    return undefined;
  }

  const nameMatch = /^<([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(trimmed);
  const tagName = nameMatch?.[1];
  if (!nameMatch || !tagName || HTML_TAGS.has(tagName.toLowerCase())) return undefined;

  const tagEnd = findTagEnd(trimmed, nameMatch[0].length);
  if (tagEnd === -1) return undefined;
  let attributesSource = trimmed.slice(nameMatch[0].length, tagEnd);
  const selfClosing = /\/\s*$/.test(attributesSource);
  if (selfClosing) attributesSource = attributesSource.replace(/\/\s*$/, "");
  const attributes = parseAttributes(attributesSource);
  if (!attributes) return undefined;

  const remainder = trimmed.slice(tagEnd + 1);
  if (selfClosing) {
    return remainder.length === 0
      ? { tagName, attributes, selfClosing: true, inlineBody: "" }
      : undefined;
  }
  if (remainder.length === 0) return { tagName, attributes, selfClosing: false };

  const closingStart = remainder.lastIndexOf("</");
  if (closingStart !== -1 && isClosingLine(remainder.slice(closingStart), tagName)) {
    return {
      tagName,
      attributes,
      selfClosing: false,
      inlineBody: remainder.slice(0, closingStart),
    };
  }
  return { tagName, attributes, selfClosing: false, bodyPrefix: remainder };
}

function findTagEnd(source: string, start: number): number {
  let quote: "\"" | "'" | undefined;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === "\"" || character === "'") quote = character;
    else if (character === ">") return index;
  }
  return -1;
}

function parseAttributes(source: string): readonly XmlContentAttribute[] | undefined {
  const attributes: XmlContentAttribute[] = [];
  const names = new Set<string>();
  let remaining = source;
  while (remaining.trim().length > 0) {
    const match = /^\s+([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*("[^"]*"|'[^']*')/.exec(remaining);
    const name = match?.[1];
    const quotedValue = match?.[2];
    if (!match || !name || !quotedValue || names.has(name)) return undefined;
    names.add(name);
    attributes.push({ name, value: decodeXmlEntities(quotedValue.slice(1, -1)) });
    remaining = remaining.slice(match[0].length);
  }
  return attributes;
}

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#96|#126);/g, (_entity, name: string) => {
    if (name === "#96") return "`";
    if (name === "#126") return "~";
    if (name === "amp") return "&";
    if (name === "lt") return "<";
    if (name === "gt") return ">";
    if (name === "quot") return "\"";
    return "'";
  });
}

function findClosingLine(
  lines: readonly SourceLine[],
  start: number,
  tagName: string,
): { readonly index: number } | undefined {
  let depth = 1;
  let fence: Fence | undefined;
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    // Extracted uploads are escaped text, not Markdown. A truncated fence inside one
    // must not consume the closing tag or the next attachment. Quick templates may
    // close on the same line as their final <user-note>.
    if (tagName === "quick-message" && line.content.trimEnd().endsWith("</quick-message>")) return { index };
    const nextFence = tagName === "promi:attachment" ? undefined : updatedFence(line.content, fence);
    if (nextFence !== fence) {
      fence = nextFence;
      continue;
    }
    if (fence) continue;

    if (isClosingLine(line.content, tagName)) {
      depth -= 1;
      if (depth === 0) return { index };
      continue;
    }
    const nested = parseOpeningLine(line.content);
    if (nested?.tagName === tagName && !nested.selfClosing && nested.inlineBody === undefined) depth += 1;
  }
  return undefined;
}

function isClosingLine(line: string, tagName: string): boolean {
  const indentation = /^ */.exec(line)?.[0].length ?? 0;
  if (indentation > 3 || line[indentation] === "\t") return false;
  const match = /^<\/([A-Za-z_][A-Za-z0-9_.:-]*)\s*>$/.exec(line.trim());
  return match?.[1] === tagName;
}

function updatedFence(line: string, current: Fence | undefined): Fence | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  const run = match?.[1];
  if (!match || !run) return current;
  const marker = run[0];
  if (marker !== "`" && marker !== "~") return current;
  if (!current) return { marker, length: run.length };
  const trailing = line.slice(match[0].length);
  if (current.marker === marker && run.length >= current.length && trailing.trim().length === 0) {
    return undefined;
  }
  return current;
}
