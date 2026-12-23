import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

import { AppError } from "../transport/errors.js";
import type { StoredSession } from "./session-store.js";

export const MAX_DEBUG_TRANSCRIPT_BYTES = 32 * 1024 * 1024;

/** Snapshot the file read-only. Never open SessionManager or hydrate an agent for diagnostics. */
export async function readDebugTranscript(
  stored: Pick<StoredSession, "id" | "title" | "sessionFile">,
): Promise<string> {
  if (!stored.sessionFile) return renderDebugTranscript(stored, "");
  const file = await open(stored.sessionFile, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile())
      throw new AppError("invalid_request", "The transcript is not a regular file");
    if (stat.size > MAX_DEBUG_TRANSCRIPT_BYTES) {
      throw new AppError(
        "invalid_request",
        "This transcript exceeds the debug viewer's 32 MiB limit",
      );
    }
    // Read only the size captured above, even if a running turn appends more data.
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return renderDebugTranscript(stored, buffer.subarray(0, offset).toString("utf8"));
  } finally {
    await file.close();
  }
}

const styles = `
:root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif; }
body { margin: 0 auto; padding: 0 20px 40px; max-width: 1100px; }
header { position: sticky; top: 0; background: Canvas; padding: 12px 0; border-bottom: 1px solid GrayText; z-index: 1; }
h1 { font-size: 20px; margin: 0; } p { margin: 6px 0; }
.controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
input[type=search] { flex: 1; min-width: 200px; padding: 8px; font: inherit; }
article { border-bottom: 1px solid GrayText; padding: 18px 0; scroll-margin-top: 220px; }
h2 { font-size: 17px; margin: 0; } h3 { font-size: 14px; margin-bottom: 4px; }
.meta, #count { font: 12px/1.6 ui-monospace, monospace; overflow-wrap: anywhere; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: 13px/1.6 ui-monospace, monospace; margin: 4px 0 14px; }
a { color: LinkText; } .warning { color: light-dark(#9b3100, #ffb38f); }
[hidden] { display: none !important; }
`;

const script = `
const search = document.querySelector('#search');
const raw = document.querySelector('#raw');
const count = document.querySelector('#count');
const rows = [...document.querySelectorAll('article')].map(element => ({
  element,
  readable: element.querySelector('.readable'),
  json: element.querySelector('.raw'),
}));
function update() {
  const query = search.value.trim().toLocaleLowerCase();
  let shown = 0;
  for (const row of rows) {
    row.readable.hidden = raw.checked;
    row.json.hidden = !raw.checked;
    const body = raw.checked ? row.json : row.readable;
    const metadata = row.element.querySelector('.entry-heading').textContent;
    row.element.hidden = !(metadata + '\\n' + body.textContent).toLocaleLowerCase().includes(query);
    if (!row.element.hidden) shown++;
  }
  count.textContent = shown + ' / ' + rows.length + ' saved entries' + (query ? ' match; order unchanged' : '');
}
let timer;
search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(update, 100); });
raw.addEventListener('change', update);
// A call/result link must also work when its destination was filtered out.
document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="#entry-"]');
  if (!link) return;
  search.value = '';
  update();
});
update();
`;

function hash(source: string): string {
  return `'sha256-${createHash("sha256").update(source).digest("base64")}'`;
}

export const TRANSCRIPT_DEBUG_CSP = [
  "default-src 'none'",
  `script-src ${hash(script)}`,
  `style-src ${hash(styles)}`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

function escape(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]!,
  );
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string"
    ? value
    : value === undefined
      ? ""
      : JSON.stringify(value, null, 2);
}

function block(label: string, value: unknown): string {
  return `<section><h3>${escape(label)}</h3><pre>${escape(text(value))}</pre></section>`;
}

type DebugEntry = { line: number; raw: string; entry: Record<string, unknown>; invalid: boolean };

/** Keep physical file order and content-block order; do not fold or hide branch entries. */
export function renderDebugTranscript(
  stored: Pick<StoredSession, "id" | "title">,
  source: string,
): string {
  const entries: DebugEntry[] = [];
  for (const [index, raw] of source.split("\n").entries()) {
    if (!raw.trim()) continue;
    try {
      const value: unknown = JSON.parse(raw);
      const entry = object(value);
      if (Object.keys(entry).length === 0) throw new Error("Not an entry object");
      entries.push({ line: index + 1, raw, entry, invalid: false });
    } catch {
      entries.push({ line: index + 1, raw, entry: {}, invalid: true });
    }
  }
  const byId = new Map(
    entries.flatMap((row) =>
      typeof row.entry.id === "string" ? [[row.entry.id, row] as const] : [],
    ),
  );
  const resultCalls = new Map<number, number>();
  const callResults = new Map<number, number[]>();
  for (const { line, entry } of entries) {
    const message = object(entry.message);
    if (message.role !== "toolResult" || typeof message.toolCallId !== "string") continue;
    let parent = entry.parentId;
    let beforeLine = line;
    while (typeof parent === "string") {
      const candidate = byId.get(parent);
      // Parent links must go backwards; malformed cycles cannot hang the viewer.
      if (!candidate || candidate.line >= beforeLine) break;
      const previous = object(candidate.entry.message);
      if (previous.role === "assistant") {
        const content = Array.isArray(previous.content) ? previous.content : [];
        if (
          content.some(
            (part) => object(part).type === "toolCall" && object(part).id === message.toolCallId,
          )
        ) {
          resultCalls.set(line, candidate.line);
          callResults.set(candidate.line, [...(callResults.get(candidate.line) ?? []), line]);
        }
        break;
      }
      beforeLine = candidate.line;
      parent = candidate.entry.parentId;
    }
  }
  const rows = entries
    .map(({ line, raw, entry, invalid }) => {
      const message = object(entry.message);
      const role = text(message.role || entry.type || "Invalid / incomplete entry");
      const metadata = [
        entry.timestamp,
        `id: ${text(entry.id)}`,
        `parent: ${text(entry.parentId)}`,
        message.stopReason,
        message.toolName,
        message.toolCallId,
        message.isError === true ? "ERROR" : undefined,
        message.provider,
        message.model,
      ]
        .filter(Boolean)
        .map(text)
        .join(" · ");
      let readable = "";
      if (invalid) {
        readable = `<p class="warning">Invalid or incomplete JSON. Refresh if a write was in progress.</p>${block("Saved line", raw)}`;
      } else if (entry.type !== "message") {
        readable = block(text(entry.type), entry);
      } else if (typeof message.content === "string") {
        readable = block("Text", message.content);
      } else if (Array.isArray(message.content)) {
        readable = message.content
          .map((part: unknown) => {
            const item = object(part);
            if (item.type === "text") return block("Text", item.text);
            if (item.type === "thinking") return block("Reasoning", item.thinking);
            if (item.type === "toolCall")
              return block(`Tool call: ${text(item.name)} · ${text(item.id)}`, item.arguments);
            if (item.type === "image")
              return block("Image", `${text(item.mimeType)} (image data available in Raw JSON)`);
            return block(text(item.type || "Content"), item);
          })
          .join("");
      } else {
        readable = block("Message", message);
      }
      const call = resultCalls.get(line);
      const links = [
        ...(call === undefined ? [] : [`<a href="#entry-${call}">Call at line ${call}</a>`]),
        ...(callResults.get(line) ?? []).map(
          (result) => `<a href="#entry-${result}">Result at line ${result}</a>`,
        ),
      ].join(" · ");
      return `<article id="entry-${line}" data-semantic-id="debug-transcript-entry">
<div class="entry-heading"><h2><a href="#entry-${line}">#${line}</a> ${escape(role)}</h2><div class="meta">${escape(metadata)}</div></div>
${links ? `<nav>${links}</nav>` : ""}
<div class="readable">${readable}</div><pre class="raw" hidden>${escape(invalid ? raw : JSON.stringify(entry, null, 2))}</pre>
</article>`;
    })
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Transcript — ${escape(stored.title)}</title><style>${styles}</style></head><body>
<header data-semantic-id="debug-transcript-controls"><h1>${escape(stored.title)}</h1>
<p class="meta">${escape(stored.id)}</p>
<p>Read-only saved transcript: all branches, tool calls, results, and compactions in file order. Not a recording of token arrival times.</p>
<div class="controls"><input id="search" type="search" aria-label="Search saved transcript" placeholder="Filter entries…" autocomplete="off">
<label><input id="raw" type="checkbox"> Raw JSON</label><a href="?chat=${encodeURIComponent(stored.id)}">Refresh</a></div>
<p id="count" role="status">${entries.length} saved entries</p>
<p class="meta">Search filters the selected view. Use browser Find to highlight text. May contain private reasoning, credentials, and tool data.</p></header>
<main data-semantic-id="debug-transcript">${rows || "<p>No saved entries yet.</p>"}</main>
<script>${script}</script></body></html>`;
}
