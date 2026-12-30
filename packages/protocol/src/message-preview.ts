import { segmentChatContent, type XmlContentBlock } from "./chat-content-segments.js";
import { parseQuickMessage } from "./quick-message.js";
import { readDesignComments, readPromptContext, readSentPicks } from "./sent-context.js";

function withNote(label: string, note?: string): string {
  return note?.trim() ? `${label}: ${note.trim()}` : label;
}

function blockPreview(block: XmlContentBlock, search: boolean): string | undefined {
  const attr = (key: string) => block.attributes.find(({ name }) => name === key)?.value.trim();
  switch (block.tagName) {
    case "promi:design-comments": return readDesignComments(block)?.label;
    case "promi:picks": {
      const picks = readSentPicks(block);
      if (!picks) return "Picks";
      const label = picks.length === 1 ? "1 pick" : `${picks.length} picks`;
      if (!search) return label;
      // Only document filenames, never message IDs, paths or element selectors.
      const details = picks.flatMap(({ source, comment, text }) => [
        source.startsWith("/") ? source.split("/").at(-1) : undefined, comment, text,
      ]);
      return withNote(label, details.filter(Boolean).join(" · "));
    }
    case "promi:attachment": return attr("name") || "Attached file";
    case "promi:skill": return withNote("Skill", attr("name"));
    case "promi:review-set": {
      const count = attr("count");
      return count && /^[1-9]\d{0,2}$/u.test(count) && Number(count) <= 200
        ? `${count} review ${count === "1" ? "comment" : "comments"}` : "Review comments";
    }
    case "promi:ui-reply": return withNote("Answers submitted", attr("title"));
    case "promi:deferred-wait": return withNote("Check-in", attr("title"));
    case "promi:prompt": {
      const prompt = readPromptContext(block);
      return prompt ? withNote(`/${prompt.name}`, prompt.note) : "Prompt template";
    }
    case "quick-message": {
      const quick = parseQuickMessage(block.raw);
      return quick ? withNote(quick.label, quick.note) : "Quick message";
    }
    default: return undefined;
  }
}

type PreviewPart =
  | { kind: "text"; value: string }
  | { kind: "context" | "template"; value: string; label: string };

/** Keep the complete original value of each part, including unknown blocks and line endings. */
export function messagePreviewParts(text: string, { search = false } = {}): PreviewPart[] {
  if (!text.includes("<promi:") && !text.includes("<quick-message")) return [{ kind: "text", value: text }];
  // Older multiline quick templates can end on the same line as their note, not a standalone close.
  const quick = parseQuickMessage(text);
  if (quick && text.indexOf("</quick-message>") === text.lastIndexOf("</quick-message>")) {
    return [{ kind: "template", value: text, label: withNote(quick.label, quick.note) }];
  }
  const parts: PreviewPart[] = [];
  let prose = "";
  for (const segment of segmentChatContent(text)) {
    if (segment.kind === "markdown") {
      prose += segment.source;
      continue;
    }
    const { raw, tagName } = segment.block;
    const label = blockPreview(segment.block, search);
    if (label === undefined) {
      prose += raw;
      continue;
    }
    // Older review sends put this fixed instruction in front of the reference.
    const legacyReview = tagName === "promi:review-set" && prose.trim() === "Check this review set for the comments I added.";
    if (prose && !legacyReview) parts.push({ kind: "text", value: prose });
    const kind = tagName === "quick-message" || tagName === "promi:prompt" ? "template" : "context";
    parts.push({ kind, value: legacyReview ? prose + raw : raw, label });
    prose = "";
  }
  if (prose || !parts.length) parts.push({ kind: "text", value: prose });
  return parts;
}

/** Display text only. Search can include pick excerpts; it must still match against the original. */
export function messagePreview(text: string, options?: { search?: boolean }): string {
  return messagePreviewParts(text, options).map(part => part.kind === "text" ? part.value : part.label).join("");
}
