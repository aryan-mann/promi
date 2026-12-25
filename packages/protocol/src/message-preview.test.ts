import { describe, expect, it } from "vitest";
import { messagePreview, messagePreviewParts } from "./message-preview.js";
import { formatPromptContext, formatSentPicks } from "./sent-context.js";

const attachment = '<promi:attachment name="Map &amp; legend.pdf" path="/uploads/internal">File instructions</promi:attachment>';
const review = '<promi:review-set path="/state/reviews.sqlite" set="00000000-0000-4000-8000-000000000123">Reviews</promi:review-set>';
const picks = formatSentPicks([
  { source: "Assistant reply d-345-0", location: "Paragraph 1", comment: "Reword", text: "An excerpt" },
  { source: "/private/mock.html", location: "#selector", comment: "Try blue", text: "Button" },
]);

describe("message previews", () => {
  it("labels mixed context without showing instructions, IDs or locations", () => {
    const source = [
      '<promi:skill name="design" location="/skills/design/SKILL.md">Instructions</promi:skill>',
      "Check these", picks, attachment, review.replace(" set=", ' count="2" set='),
      '<promi:ui-reply form="poll" title="Lunch" answer="internal">{"food":"Soup"}</promi:ui-reply>',
      '<promi:deferred-wait id="internal" title="Meet later">Reminder</promi:deferred-wait>',
    ].join("\n\n");
    expect(messagePreview(source)).toBe([
      "Skill: design", "Check these", "2 picks", "Map & legend.pdf", "2 review comments", "Answers submitted: Lunch", "Check-in: Meet later",
    ].join("\n\n"));
    expect(messagePreview(picks, { search: true })).toBe("2 picks: Reword · An excerpt · mock.html · Try blue · Button");
    expect(messagePreviewParts(source).map(part => part.value).join("")).toBe(source);
  });

  it("preserves literal examples, unknown blocks and unwrapped prose", () => {
    for (const source of ["```xml\n" + attachment + "\n```", `See ${attachment}`, "<promi:other>Data</promi:other>", "Check this review set for the comments I added."]) {
      expect(messagePreview(source)).toBe(source);
    }
    const old = `Check this review set for the comments I added.\n\n${review}`;
    expect(messagePreview(old)).toBe("Review comments");
    expect(messagePreviewParts(old).map(part => part.value).join("")).toBe(old);
  });

  it("shows only the named template and note, even for a legacy multiline quick message", () => {
    expect(messagePreview(formatPromptContext("plan", "Use note twice: note", "note"))).toBe("/plan: note");
    expect(messagePreview('<quick-message kind="umm" label="Clarify">Instructions\n<user-note>A &amp; B</user-note></quick-message>')).toBe("Clarify: A & B");
    expect(messagePreview('<promi:prompt name="plan">invalid</promi:prompt>')).toBe("Prompt template");
  });
});
