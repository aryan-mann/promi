export type MessageSurface = "chat" | "model";
export interface MessageTemplate {
  readonly placement: "prefix" | "body" | "suffix";
  readonly template: string;
  readonly priority?: number;
}
export type MessageRenderRule = Partial<MessageTemplate> & Partial<Record<MessageSurface, MessageTemplate | null>>;
export type MessageRenderRules = Readonly<Record<string, MessageRenderRule>>;
export type MessageContext = Readonly<Record<string, Readonly<Record<string, string>>>>;

const slot = /\{\{([a-zA-Z][a-zA-Z0-9_]*)\}\}/gu;
const literal = (text: string) => text;

/** Templates are host configuration, not markup inferred from message text. Interpolation runs once. */
export function renderMessageContext(content: string, context: MessageContext, rules: MessageRenderRules, surface: MessageSurface,
  escape: (text: string) => string = literal) {
  const matched = Object.entries(context).flatMap(([key, values]) => {
    if (!Object.hasOwn(rules, key)) return [];
    const rule = rules[key]!;
    const spec = rule[surface] !== undefined ? rule[surface] : rule;
    if (!spec?.placement || spec.template === undefined) return [];
    const { placement, template, priority = 0 } = spec;
    // Only a body template can consume the original text, and only once.
    const usesContent = [...template.matchAll(slot)].filter(m => m[1] === "content").length;
    if (usesContent > (placement === "body" ? 1 : 0)) return [];
    let missing = false;
    const rendered = template.replace(slot, (_, name: string) => {
      if (name === "content") return escape(content);
      if (Object.hasOwn(values, name)) return escape(values[name]!);
      missing = true;
      return "";
    });
    return missing ? [] : [{ key, placement, priority, rendered }];
  });
  matched.sort((a, b) => b.priority - a.priority || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const bodies = matched.filter(item => item.placement === "body");
  return {
    prefix: matched.filter(item => item.placement === "prefix").map(item => item.rendered).join(""),
    body: bodies.length === 1 ? bodies[0]!.rendered : content,
    suffix: matched.filter(item => item.placement === "suffix").reverse().map(item => item.rendered).join(""),
    bodyConflict: bodies.length > 1,
  };
}

export function escapeMessageMarkup(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
