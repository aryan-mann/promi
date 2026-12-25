import { parseQuickMessage, type QuickMessage, escapeMessageMarkup, renderMessageContext, type MessageRenderRules } from "@promi/protocol";

export const WRAP_UP_DELAY_MS = 3 * 60 * 1_000;
export const CATCH_UP_DELAY_MS = 6 * 60 * 60 * 1_000;

export const WRAP_UP_QUICK_MESSAGE =
  '<quick-message kind="wrap-up">Please wrap up your current task quickly, I want to discuss where you are going before you proceed further. This is not meant for you to stop your task, just pause so we can chat.</quick-message>';

export const CATCH_UP_QUICK_MESSAGE =
  '<quick-message kind="catch-up">The user clicked a button called Catch me up. Give them a concise refresher on what was being worked on, the purpose of the current goal and this conversation, and any remaining decisions or important context. They have likely forgotten the context, so focus on the high-level story and the details they need to remember rather than going very in-depth.</quick-message>';

export { parseQuickMessage, type QuickMessage } from "@promi/protocol";

interface SteerableSession {
  steer(text: string): Promise<void>;
}

/** Deliver Wrap up into the active turn instead of the ordinary message queue. */
export function deliverWrapUpQuickMessage(session: SteerableSession): Promise<void> {
  return session.steer(WRAP_UP_QUICK_MESSAGE);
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
