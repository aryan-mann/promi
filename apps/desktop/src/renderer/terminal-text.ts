export type TerminalTextPart =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "link"; readonly value: string; readonly href: string };

const PLAIN_HTTP_URL = /https?:\/\/[^\s<>"']+/gu;

/**
 * Converts terminal-oriented extension text into inert display segments.
 *
 * Promi only interprets OSC 8 hyperlinks on extension-owned UI surfaces. Everything else remains
 * text after terminal controls are removed; arbitrary assistant and tool output does not pass
 * through this parser.
 */
export function terminalTextParts(value: string): TerminalTextPart[] {
  const parts: TerminalTextPart[] = [];
  const osc8 = /\u001B\]8;([^;]*);([^\u0007\u001B]*)(?:\u0007|\u001B\\)([\s\S]*?)\u001B\]8;;(?:\u0007|\u001B\\)/gu;
  let cursor = 0;

  for (const match of value.matchAll(osc8)) {
    const start = match.index;
    appendPlainText(parts, value.slice(cursor, start));

    const destination = safeHttpUrl(match[2] ?? "");
    const label = stripTerminalControls(match[3] ?? "");
    if (destination) {
      parts.push({ kind: "link", value: label || destination, href: destination });
    } else {
      appendText(parts, label);
    }

    cursor = start + match[0].length;
    if (destination) cursor += repeatedFallbackLength(value.slice(cursor), destination);
  }

  appendPlainText(parts, value.slice(cursor));
  return parts;
}

export function terminalTextContent(value: string): string {
  return terminalTextParts(value).map((part) => part.value).join("");
}

function appendPlainText(parts: TerminalTextPart[], value: string): void {
  const text = stripTerminalControls(value);
  let cursor = 0;
  for (const match of text.matchAll(PLAIN_HTTP_URL)) {
    const start = match.index;
    const candidate = match[0];
    appendText(parts, text.slice(cursor, start));

    const destination = candidate.replace(/[),.;:!?\]}]+$/u, "");
    const suffix = candidate.slice(destination.length);
    if (safeHttpUrl(destination)) {
      parts.push({ kind: "link", value: destination, href: destination });
    } else {
      appendText(parts, destination);
    }
    appendText(parts, suffix);
    cursor = start + candidate.length;
  }
  appendText(parts, text.slice(cursor));
}

function appendText(parts: TerminalTextPart[], value: string): void {
  if (!value) return;
  const previous = parts.at(-1);
  if (previous?.kind === "text") {
    parts[parts.length - 1] = { kind: "text", value: previous.value + value };
    return;
  }
  parts.push({ kind: "text", value });
}

function safeHttpUrl(value: string): string | undefined {
  const candidate = stripTerminalControls(value).trim();
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? candidate : undefined;
  } catch {
    return undefined;
  }
}

function repeatedFallbackLength(value: string, destination: string): number {
  let cursor = value.startsWith("\r\n") ? 2 : value.startsWith("\n") ? 1 : 0;
  if (cursor === 0) return 0;
  while (value[cursor] === " " || value[cursor] === "\t") cursor += 1;
  if (!value.startsWith(destination, cursor)) return 0;

  let end = cursor + destination.length;
  while (value[end] === " " || value[end] === "\t") end += 1;
  const next = value[end];
  if (next !== undefined && next !== "\r" && next !== "\n") return 0;
  return end;
}

function stripTerminalControls(value: string): string {
  return value
    .replace(/\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/gu, "")
    .replace(/\u001B\][^\u0007\u001B]*$/gu, "")
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/gu, "")
    .replace(/\u001B[@-_]/gu, "")
    .replace(/\u001B/gu, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001A\u001C-\u001F\u007F-\u009F]/gu, "");
}
