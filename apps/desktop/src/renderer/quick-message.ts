import { escapeMessageMarkup, renderMessageContext, type MessageRenderRules } from "@promi/protocol";

export const WRAP_UP_DELAY_MS = 3 * 60 * 1_000;
export const CATCH_UP_DELAY_MS = 6 * 60 * 60 * 1_000;

export const WRAP_UP_QUICK_MESSAGE =
  '<quick-message kind="wrap-up">Please wrap up your current task quickly, I want to discuss where you are going before you proceed further. This is not meant for you to stop your task, just pause so we can chat.</quick-message>';

export const CATCH_UP_QUICK_MESSAGE =
  '<quick-message kind="catch-up">The user clicked a button called Catch me up. Give them a concise refresher on what was being worked on, the purpose of the current goal and this conversation, and any remaining decisions or important context. They have likely forgotten the context, so focus on the high-level story and the details they need to remember rather than going very in-depth.</quick-message>';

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

interface SteerableSession {
  steer(text: string): Promise<void>;
}

/** Deliver Wrap up into the active turn instead of the ordinary message queue. */
export function deliverWrapUpQuickMessage(session: SteerableSession): Promise<void> {
  return session.steer(WRAP_UP_QUICK_MESSAGE);
}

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

const quickMessageRules = {
  quickMessage: { chat: {
    placement: "body",
    template: '<quick-message kind="{{kind}}" label="{{label}}"><user-note>{{content}}</user-note></quick-message>',
  } },
} satisfies MessageRenderRules;

/** Adapt existing quick-message XML without rewriting retained conversations or user prompt templates. */
export function presentQuickMessage(value: string): Pick<QuickMessage, "kind" | "label" | "note"> | undefined {
  const quick = parseQuickMessage(value);
  if (!quick) return undefined;
  const { body } = renderMessageContext(quick.note ?? "", { quickMessage: { kind: quick.kind, label: quick.label } },
    quickMessageRules, "chat", escapeMessageMarkup);
  const rendered = parseQuickMessage(body);
  if (!rendered) return undefined;
  return { kind: rendered.kind, label: rendered.label, ...(rendered.note ? { note: rendered.note } : {}) };
}

function decodeXmlText(value: string): string {
  return value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", "\"").replaceAll("&amp;", "&");
}

export function shouldOfferWrapUp(
  active: boolean,
  startedAt: number | undefined,
  now: number,
): boolean {
  return active && startedAt !== undefined && now - startedAt >= WRAP_UP_DELAY_MS;
}

export function shouldOfferCatchUp(
  active: boolean,
  lastMessageAt: number | undefined,
  now: number,
): boolean {
  return active && lastMessageAt !== undefined && now - lastMessageAt >= CATCH_UP_DELAY_MS;
}
