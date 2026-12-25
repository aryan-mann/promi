import { formatPromptContext, MAX_SESSION_MESSAGE_CHARS, parseQuickMessage, readSentPicks, segmentChatContent, type XmlContentBlock } from "@promi/protocol";
import { z } from "zod";
import type { TemplateExpansion } from "../prompts/prompt-templates.js";

// Both upload references and legacy inline documents carry these composer attributes.
const attachmentAttributes = z.object({
  name: z.string(), kind: z.string(), size: z.string().regex(/^\d+$/u), untrusted: z.literal("true"),
  path: z.string().optional(), warning: z.string().optional(), "inline-image": z.string().regex(/^\d+$/u).optional(),
}).strict();

function isComposerAttachment(block: XmlContentBlock): boolean {
  if (block.tagName !== "promi:attachment") return false;
  const attributes = Object.fromEntries(block.attributes.map(({ name, value }) => [name, value]));
  return attachmentAttributes.safeParse(attributes).success;
}

export interface TemplateInput {
  note: string;
  /** Original separators and blocks, not subject to quote grouping or substitution. */
  context: string;
}

/** Only after resolving a template: peel off the composer's trailing [Picks] [files…] sequence. */
export function templateInput(text: string, name: string): TemplateInput {
  let end = text.length;
  if (text.endsWith("</promi:picks>") || text.endsWith("</promi:attachment>")) {
    const segments = segmentChatContent(text);
    for (let i = segments.length - 1; i > 0; i -= 2) {
      const segment = segments[i], before = segments[i - 1];
      if (segment?.kind !== "xml" || before?.kind !== "markdown" || !before.source.endsWith("\n\n")) break;
      const picks = readSentPicks(segment.block);
      if (!picks && !isComposerAttachment(segment.block)) break;
      end -= segment.block.raw.length + 2;
      if (picks || before.source !== "\n\n") break;
    }
  }
  return { note: text.slice(name.length + 1, end).trim(), context: text.slice(end) };
}

/** Keep authored quick messages and avoid making an otherwise replayable message too large. */
export function templateMessageText({ name, text, note, context }: TemplateExpansion & TemplateInput): string {
  const budget = MAX_SESSION_MESSAGE_CHARS - context.length;
  if (text.length + note.length < budget && !parseQuickMessage(text)) {
    const wrapped = formatPromptContext(name, text, note);
    if (wrapped.length <= budget) return wrapped + context;
  }
  return text + context;
}
