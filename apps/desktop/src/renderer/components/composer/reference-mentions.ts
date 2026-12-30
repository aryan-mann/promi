import type { PluginReference } from "../plugin-references.js";
import { composerMentionStart } from "./suggestion-queries.js";

export function referenceMentions(references: Iterable<PluginReference>, text: string, cursor: number) {
  const start = composerMentionStart(text, cursor, ["@"]);
  if (start === undefined) return [];
  const search = text.slice(start + 1, cursor).replace(/^"/u, "").toLowerCase();
  const matches: PluginReference[] = [];
  for (const reference of references) {
    const { label, uri, description } = reference;
    if ([label, uri, description].some(field => field?.toLowerCase().includes(search))) matches.push(reference);
    if (matches.length === 20) break;
  }
  return matches.map(reference => ({
    reference, start, value: reference.uri, label: reference.label,
    description: `${reference.uri} · ${reference.panel.title}`,
  }));
}

export function insertReference(text: string, start: number, cursor: number, reference: Pick<PluginReference, "label" | "uri">) {
  // Character references keep punctuation literal through XML, math and GFM preprocessing
  // (including labels such as "a](url)", backticks and nested images).
  const label = reference.label.replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/gu, char => ".-".includes(char) ? char : `&#${char.charCodeAt(0)};`);
  return replaceMention(text, start, cursor, `[${label}](${reference.uri})`);
}

export function replaceMention(text: string, start: number, cursor: number, value: string, continuing = false) {
  const closed = text.startsWith('@"', start) && text[cursor] === '"';
  const suffix = text.slice(closed ? cursor + 1 : cursor);
  const space = continuing || !value || /^[\s,.;:!?)]/u.test(suffix) ? "" : " ";
  const before = text.slice(0, start) + value + space;
  return { text: before + suffix, cursor: before.length };
}
