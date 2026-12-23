import { createHash } from "node:crypto";
import {
  messageUiAnswerSchema, parseMessageUi, sessionMessageSchema, validateMessageUiAnswer,
  type MessageUiAnswer, type MessageUiNode, type MessageUiRegistry,
} from "@promi/protocol";
import { AppError } from "../../transport/errors.js";

const hasSubmit = (nodes: readonly MessageUiNode[]): boolean => nodes.some((node) => node.kind === "element" &&
  ((node.name === "promi:submit" && node.attributes.disabled !== "true") || hasSubmit(node.children)));

/** Reconstruct the form from the authoritative assistant source, not client-provided markup. */
export function prepareMessageUiAnswer(source: string, sourceEntryId: string, input: MessageUiAnswer, registry: MessageUiRegistry): { answerId: string; text: string } {
  const answer = messageUiAnswerSchema.parse(input);
  if (answer.registryRevision !== registry.revision) throw new AppError("invalid_request", "UI components changed. Refresh before replying.");
  const matches = parseMessageUi(source, registry.components).filter((document) => document.id === answer.uiId);
  const document = matches[0];
  if (matches.length !== 1 || !document || !document.complete || document.errors.length || !hasSubmit(document.nodes)) {
    throw new AppError("invalid_request", "This reply form is incomplete, invalid, or no longer available.");
  }
  const errors = validateMessageUiAnswer(document, answer.values);
  if (errors.length) throw new AppError("invalid_request", errors.join("; "));
  // Canonical entry IDs make live/historical aliases the same one-shot answer boundary.
  const answerId = createHash("sha256").update(JSON.stringify([sourceEntryId, answer.uiId])).digest("hex");
  const text = messageUiReplyText(answer.uiId, answerId, answer.values, document.title);
  sessionMessageSchema.parse({ text, images: [] });
  return { answerId, text };
}

export const MESSAGE_UI_ANSWER_ENTRY = "promi.message-ui-answer";

/**
 * A host XML context block the renderer collapses into an "Answers submitted" card. The body stays
 * plain JSON for the model; JSON's own \u escapes keep markup, entities and fence markers out of it,
 * so a value can never close the wrapper early or hide it inside a code fence.
 */
export function messageUiReplyText(uiId: string, answerId: string, values: Readonly<Record<string, string | boolean>>, title?: string): string {
  const body = JSON.stringify(values, null, 2).replace(/[<>&`~]/gu, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const heading = title === undefined ? "" : ` title="${title.replace(/[&<>"]/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character]!)}"`;
  return `<promi:ui-reply form="${uiId}"${heading} answer="${answerId}">\n${body}\n</promi:ui-reply>`;
}
