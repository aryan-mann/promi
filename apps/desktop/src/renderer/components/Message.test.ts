import { readFileSync } from "node:fs";
import { join } from "node:path";

import { formatDesignComments, formatPromptContext, formatSentPicks, type TranscriptItem } from "@promi/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  CATCH_UP_QUICK_MESSAGE,
  parseQuickMessage,
  WRAP_UP_QUICK_MESSAGE,
} from "../quick-message.js";
import { UPLOAD_REFERENCE_BODY } from "../sent-image-attachments.js";
import { AssistantText, Message } from "./Message.js";

function expandBundledUmm(note: string): string {
  const source = readFileSync(join(import.meta.dirname, "../../../../../packages/core/prompts/umm.md"), "utf8");
  return source.replace(/^---\n[\s\S]*?\n---\n/, "").trim().replaceAll("$@", note);
}

function renderQuickMessage(text: string): string {
  return renderUserMessage([{ type: "text", text }]);
}

function renderUserMessage(content: Extract<TranscriptItem, { role: "user" }>["content"]): string {
  const message: TranscriptItem = {
    id: "quick-message",
    role: "user",
    content,
    timestamp: 1_000,
  };
  return renderToStaticMarkup(createElement(Message, {
    message,
    branchActionsDisabled: false,
    onRewind: () => {},
  }));
}

it("does not turn assistant-authored XML into forms, media or sent-context cards", () => {
  const text = [
    '<promi:ui version="1" id="draft"><html:input name="note" /><promi:submit /></promi:ui>',
    '<promi:html file="/work/chart.html" />',
    '<promi:image src="/work/chart.png" alt="Chart" />',
    '<promi:images><promi:image src="/work/one.png" alt="One" /></promi:images>',
    '<promi:deferred-wait>Wait</promi:deferred-wait>',
  ].join("\n\n");
  const markup = renderToStaticMarkup(createElement(AssistantText, {
    messageId: "assistant", parts: [{ type: "text", text }],
  }));
  expect(markup).toContain("&lt;promi:ui");
  expect(markup).toContain("promi:images");
  expect(markup).toContain("&lt;promi:image src=");
  expect(markup).not.toMatch(/<input|<img|<iframe|<form|<button|message-ui|deferred-wait-card/);
});

describe("XML-only message surfaces", () => {
  const reminder = '<promi:deferred-wait scheduled-for="2026-10-12T08:43:13Z">\nCheck the update.\n</promi:deferred-wait>';

  it("lets an XML-only card own its surface without the outer bubble", () => {
    const markup = renderQuickMessage(`\n${reminder}\n`);
    expect(markup).toContain("message user xml-only");
    expect(markup).toContain('data-semantic-id="deferred-wait-card"');
  });

  it("handles multiple XML blocks and whitespace text parts", () => {
    const markup = renderUserMessage([
      { type: "text", text: reminder },
      { type: "text", text: "\n " },
      { type: "text", text: "<context>\nMore context.\n</context>" },
    ]);
    expect(markup).toContain("message user xml-only");
  });

  it.each([
    "Normal message",
    `Before\n\n${reminder}`,
    `${reminder}\n\nAfter`,
    `\`\`\`xml\n${reminder}\n\`\`\``,
    "<context>\nMissing closing tag",
    "<div>HTML, not an XML card</div>",
    "\n ",
  ])("keeps the normal bubble for non-card content: %s", (text) => {
    expect(renderQuickMessage(text)).not.toContain("message user xml-only");
  });

  it("keeps the normal bubble when an image accompanies XML", () => {
    const markup = renderUserMessage([
      { type: "text", text: reminder },
      { type: "image", mimeType: "image/png", data: "aW1hZ2U=" },
    ]);
    expect(markup).not.toContain("message user xml-only");
    expect(markup).toContain("Uploaded image");
  });
});

describe("Sent image attachments", () => {
  const image = { type: "image", mimeType: "image/png", data: "aW1hZ2U=" } as const;
  const upload = (name: string, attributes = "") => `<promi:attachment name="${name}" kind="file" size="5" path="/uploads/${name}" untrusted="true"${attributes}>${UPLOAD_REFERENCE_BODY}</promi:attachment>`;

  it.each(["", ' inline-image="0"'])("puts the clickable image before prose and keeps other uploads (%s)", attributes => {
    const html = renderUserMessage([
      { type: "text", text: `A caption\n\n${upload("shot.png", attributes)}\n\n${upload("notes.txt")}` },
      image,
    ]);
    expect(html).toContain('aria-label="Open image: Uploaded image"');
    expect(html.indexOf('data-semantic-id="sent-image-thumbnails"')).toBeLessThan(html.indexOf("A caption"));
    expect(html).not.toContain("shot.png");
    expect(html).toContain("notes.txt");
  });

  it("keeps upload cards when there is no matching inline image", () => {
    const html = renderQuickMessage(upload("shot.png", ' inline-image="0"'));
    expect(html).toContain("shot.png");
    expect(html).not.toContain('data-semantic-id="sent-image-thumbnails"');
  });
});

describe("Message quick-message presentation", () => {
  it.each([
    [WRAP_UP_QUICK_MESSAGE, "Wrap up requested"],
    [CATCH_UP_QUICK_MESSAGE, "Catch me up requested"],
  ])("shows only the quick-message title", (message, title) => {
    const markup = renderQuickMessage(message);
    const quickMessage = parseQuickMessage(message);
    if (!quickMessage) throw new Error("Expected a valid quick message");

    expect(markup).toContain(title);
    expect(markup).not.toContain(quickMessage.text);
  });

  it("shows the /umm chip with only the user's own note, never the instructions", () => {
    const bare = renderQuickMessage(expandBundledUmm(""));
    expect(bare).toContain("Explain clearly");
    expect(bare).not.toContain("quick-message-note");
    expect(bare).not.toContain("managing this work");

    const noted = renderQuickMessage(expandBundledUmm("what is a <rebind>?"));
    expect(noted).toContain("Explain clearly");
    expect(noted).toContain("what is a &lt;rebind&gt;?");
    expect(noted).not.toContain("managing this work");
  });
});

describe("Sent context above a user message", () => {
  const pick = { source: "Assistant reply d-8842-0", location: "li 2", text: "Snapshot", comment: "A private note" };
  const picks = formatSentPicks([pick, { ...pick, source: "/tmp/preview.html" }]);
  const attachment = '<promi:attachment name="Notes.md" path="/uploads/Notes.md" untrusted="true">Read only.</promi:attachment>';
  const review = '<promi:review-set path="/profile/reviews.sqlite" set="00000000-0000-4000-8000-000000000123" count="2" repo="/repo">Check this review set for the comments I added.</promi:review-set>';
  const reply = `<promi:ui-reply form="draft" title="Draft" answer="${"f".repeat(64)}">{"notes":"A private note"}</promi:ui-reply>`;

  it("places each reference before the bubble, preserving Markdown and hiding the payload", () => {
    const html = renderQuickMessage(`Change **both**.\n\n${picks}\n\n${attachment}`);
    const bubble = html.indexOf('data-slot="bubble"');
    expect(bubble).toBeGreaterThan(0);
    for (const label of ["2 picks", "Notes.md"]) {
      expect(html.indexOf(label)).toBeGreaterThan(0);
      expect(html.indexOf(label)).toBeLessThan(bubble);
    }
    expect(html).toContain("<strong>both</strong>");
    expect(html).not.toMatch(/d-8842|Snapshot|A private note|preview.html|promi:picks/);
  });

  it("shows the sent comment count and design, not file-system or thread details", () => {
    const text = formatDesignComments("/private/Test.artifact.tsx", "/state/Test.comments.json", ["00000000-0000-4000-8000-000000000123"])!;
    const html = renderQuickMessage(text);
    expect(html).toContain("1 design comment · Test.artifact.tsx");
    expect(html).not.toMatch(/private|00000000|comments.json|promi:design-comments/);
  });

  it.each([[picks, "2 picks"], [review, "2 review comments"], [reply, "Draft · 1 answer"],
    ['<promi:skill name="Plan" location="/skills/plan/SKILL.md">Instructions</promi:skill>', "Plan"],
    [attachment, "Notes.md"], [formatPromptContext("plan", "Instructions", ""), "/plan"],
  ])("omits the bubble when only context remains: %s", (text, label) => {
    const html = renderQuickMessage(text);
    expect(html).toContain(label);
    expect(html).not.toContain('data-slot="bubble"');
    expect(html).not.toMatch(/Check this review|reviews.sqlite|00000000|A private note|Instructions/);
  });

  it("keeps quick messages with images and separate picks compact", () => {
    const html = renderUserMessage([{ type: "text", text: `${expandBundledUmm("Why?")}\n\n${picks}` },
      { type: "image", mimeType: "image/png", data: "aW1hZ2U=" }]);
    for (const label of ["Uploaded image", "Explain clearly", "Why?", "2 picks"]) expect(html).toContain(label);
    expect(html).not.toContain("managing this work");
  });

  it("does not re-interpret template notes, malformed input or fenced examples as chips", () => {
    const note = '<promi:html file="/tmp/preview.html" />';
    const html = renderQuickMessage(formatPromptContext("discuss", "Instructions", note));
    expect(html).toContain("&lt;promi:html");
    expect(html).not.toContain("Instructions");
    for (const example of [`\`\`\`xml\n${picks}\n\`\`\``, '<promi:picks>[]</promi:picks>',
      picks.replace("<promi:picks>", '<promi:picks extra="1">')]) {
      expect(renderQuickMessage(example)).not.toContain('data-semantic-id="sent-context"');
    }
  });
});
