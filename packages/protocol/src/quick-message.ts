/**
 * A user turn wrapped in `<quick-message kind="…">`. Promi's own buttons use the built-in kinds;
 * any prompt template can produce one too, naming its chip with a `label` attribute.
 */
export interface QuickMessage {
  kind: string;
  /** Chip title: the template's `label`, or a built-in kind's own. */
  label: string;
  text: string;
  /** What the user typed into the template's `<user-note>`, if anything. */
  note?: string;
}

const BUILT_IN_LABELS: Readonly<Record<string, string>> = {
  "wrap-up": "Wrap up requested",
  "catch-up": "Catch me up requested",
};

const QUICK_MESSAGE_PATTERN =
  /^\s*<quick-message((?:\s+[a-z][a-z-]*=(?:"[^"]*"|'[^']*'))+)\s*>([\s\S]*?)<\/quick-message>\s*$/;
const ATTRIBUTE_PATTERN = /\s+([a-z][a-z-]*)=(?:"([^"]*)"|'([^']*)')/g;
const KIND_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_LABEL_LENGTH = 80;
const USER_NOTE_PATTERN = /<user-note>([\s\S]*?)<\/user-note>/;

export function parseQuickMessage(value: string): QuickMessage | undefined {
  const match = QUICK_MESSAGE_PATTERN.exec(value);
  const text = match?.[2]?.trim();
  if (!match?.[1] || !text) return undefined;
  const attributes = new Map<string, string>();
  for (const [, name, double, single] of match[1].matchAll(ATTRIBUTE_PATTERN)) {
    if (!name || attributes.has(name) || (name !== "kind" && name !== "label")) return undefined;
    attributes.set(name, decodeXmlText(double ?? single ?? ""));
  }
  const kind = attributes.get("kind");
  if (!kind || !KIND_PATTERN.test(kind)) return undefined;
  const label = attributes.get("label")?.trim() || BUILT_IN_LABELS[kind];
  if (!label || label.length > MAX_LABEL_LENGTH) return undefined;
  const note = decodeXmlText(USER_NOTE_PATTERN.exec(text)?.[1]?.trim() ?? "");
  return note ? { kind, label, text, note } : { kind, label, text };
}

function decodeXmlText(value: string): string {
  return value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", "\"").replaceAll("&amp;", "&");
}
