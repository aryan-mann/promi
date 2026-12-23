import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { TranscriptItem } from "@promi/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  CATCH_UP_QUICK_MESSAGE,
  parseQuickMessage,
  WRAP_UP_QUICK_MESSAGE,
} from "../quick-message.js";
import { UPLOAD_REFERENCE_BODY } from "../sent-image-attachments.js";
import { Message } from "./Message.js";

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
