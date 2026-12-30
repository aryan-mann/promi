import { z } from "zod";
import type { XmlContentBlock } from "./chat-content-segments.js";
import { escapeMessageMarkup } from "./message-context.js";

export const MAX_PICKS = 12;
export const MAX_PICK_EXCERPT = 4000;
export const MAX_PICK_COMMENT = 2000;

/** The draft's local editing ID is deliberately not part of the submitted reference. */
export const sentPickSchema = z.object({
  source: z.string().min(1).max(4096), location: z.string().min(1).max(512),
  text: z.string().max(MAX_PICK_EXCERPT), comment: z.string().max(MAX_PICK_COMMENT),
}).strict();
export type SentPick = z.infer<typeof sentPickSchema>;
const sentPicks = z.array(sentPickSchema).min(1).max(MAX_PICKS);
const promptBody = z.object({ prompt: z.string().min(1).max(1_048_576), note: z.string().max(60_000) }).strict();
export const promptAttributes = z.object({ name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u) }).strict();

/** JSON escaping, not entity substitution: excerpts cannot end the wrapper or create UI. */
export function messageContextJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/[<>&`~]/gu, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function jsonBody(block: XmlContentBlock): unknown {
  try { return JSON.parse(block.body); } catch { return undefined; }
}

export function formatSentPicks(picks: readonly SentPick[]): string {
  if (!picks.length) return "";
  const items = picks.map(({ source, location, text, comment }) => ({ source, location, text, comment }));
  return `<promi:picks>\n${messageContextJson(items)}\n</promi:picks>`;
}

export function readSentPicks(block: XmlContentBlock): readonly SentPick[] | undefined {
  if (block.tagName !== "promi:picks" || block.attributes.length) return undefined;
  return sentPicks.safeParse(jsonBody(block)).data;
}

export function formatPromptContext(name: string, prompt: string, note: string): string {
  if (!promptAttributes.safeParse({ name }).success || !promptBody.safeParse({ prompt, note }).success) return prompt;
  return `<promi:prompt name="${escapeMessageMarkup(name)}">\n${messageContextJson({ prompt, note })}\n</promi:prompt>`;
}

export function readPromptContext(block: XmlContentBlock) {
  if (block.tagName !== "promi:prompt" || block.attributes.length !== 1) return undefined;
  const attribute = block.attributes[0];
  if (attribute?.name !== "name" || !promptAttributes.safeParse({ name: attribute.value }).success) return undefined;
  const body = promptBody.safeParse(jsonBody(block));
  return body.success ? { name: attribute.value, ...body.data } : undefined;
}

// A design review is a reference to an explicit set of discussions, not a
// copy of the TSX, private comments, or unrelated composer attachments.
const designRequest = "Read promi://features/design-reviews.md, then review only the referenced design comments.";
const designReference = z.strictObject({
  request: z.literal(designRequest),
  path: z.string().max(8192).regex(/^\/(?!\/)[^\0\r\n]+\.artifact\.tsx$/iu).refine(p => !p.split("/").includes("..")),
  commentsFile: z.string().startsWith("/").endsWith(".comments.json").max(8192),
  ids: z.array(z.uuid()).min(1).refine(ids => new Set(ids).size === ids.length),
});

export function formatDesignComments(path: string, commentsFile: string, ids: readonly string[]) {
  const data = designReference.safeParse({ request: designRequest, path, commentsFile, ids });
  if (!data.success) return undefined;
  return `<promi:design-comments>\n${messageContextJson(data.data)}\n</promi:design-comments>`;
}

export function readDesignComments(block: XmlContentBlock) {
  if (block.tagName !== "promi:design-comments" || block.attributes.length) return undefined;
  const data = designReference.safeParse(jsonBody(block));
  if (!data.success) return undefined;
  const { path, ids } = data.data;
  const label = `${ids.length} design ${ids.length === 1 ? "comment" : "comments"} · ${path.split("/").at(-1)}`;
  return { path, label };
}
