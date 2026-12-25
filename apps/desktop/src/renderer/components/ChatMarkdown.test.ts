import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { deferredWaitMessage } from "./deferred-wait-message.fixture.js";
import { messageUiReplyText } from "../../../../../packages/core/src/core/system/product-tools/message-ui.js";
import { CanvasActionsProvider } from "../canvas/actions.js";
import { MARKDOWN_TABLE_SHORT_CELL_LENGTH, markdownTableCellWrap } from "../markdown-table.js";
import { decodeXmlEntities, segmentChatContent, type XmlContentBlock } from "../chat-content-segments.js";
import {
  ChatMarkdown,
  isExternalChatLink,
  localFilePath,
  prepareChatMarkdown,
} from "./ChatMarkdown.js";
import { createXmlContentRegistry, xmlContentRegistry, repeatingWaitText, reviewSetReference, skillFilePath, XmlContent } from "./XmlContent.js";

describe("segmentChatContent", () => {
  it("extracts a skill block while preserving surrounding Markdown and raw XML", () => {
    const source = [
      "Before",
      "",
      '<skill name="review &amp; ship" mode=\'careful\'>',
      "# Review",
      "",
      "Use **small** changes.",
      "</skill>",
      "",
      "After",
    ].join("\n");

    const segments = segmentChatContent(source);
    expect(segments).toEqual([
      { kind: "markdown", source: "Before\n\n" },
      {
        kind: "xml",
        block: {
          tagName: "skill",
          attributes: [
            { name: "name", value: "review & ship" },
            { name: "mode", value: "careful" },
          ],
          body: "# Review\n\nUse **small** changes.\n",
          raw: '<skill name="review &amp; ship" mode=\'careful\'>\n# Review\n\nUse **small** changes.\n</skill>',
        },
      },
      { kind: "markdown", source: "\n\nAfter" },
    ]);
    expect(reconstruct(segments)).toBe(source);
  });

  it("extracts a multiline block whose body starts on the opening-tag line", () => {
    const source = [
      '<skill name="send-message"> References are relative to /skills/send-message.',
      "",
      "# Send a message",
      "Do the thing.",
      "</skill>",
      "continue normally",
    ].join("\n");

    const segments = segmentChatContent(source);
    expect(segments[0]).toMatchObject({
      kind: "xml",
      block: {
        tagName: "skill",
        body: " References are relative to /skills/send-message.\n\n# Send a message\nDo the thing.\n",
      },
    });
    expect(reconstruct(segments)).toBe(source);
  });

  it("extracts unknown, inline, self-closing, and nested custom elements", () => {
    const source = [
      '<context source="profile">one line</context>',
      "<notice />",
      "<group>",
      "<group>",
      "nested",
      "</group>",
      "</group >",
      "<constructor>safe fallback</constructor >",
    ].join("\n");

    const segments = segmentChatContent(source);
    expect(segments.filter((segment) => segment.kind === "xml")).toHaveLength(4);
    expect(segments[0]).toMatchObject({
      kind: "xml",
      block: { tagName: "context", body: "one line" },
    });
    expect(segments[2]).toMatchObject({
      kind: "xml",
      block: { tagName: "notice", body: "" },
    });
    expect(segments[4]).toMatchObject({
      kind: "xml",
      block: { tagName: "group", body: "<group>\nnested\n</group>\n" },
    });
    expect(segments[6]).toMatchObject({
      kind: "xml",
      block: { tagName: "constructor", body: "safe fallback" },
    });
    expect(reconstruct(segments)).toBe(source);
  });

  it("leaves standard Markdown HTML, comparisons, and inline code untouched", () => {
    const sources = [
      "<details>\n<summary>More</summary>\nText\n</details>",
      "<div>\nordinary HTML\n</div>",
      "<pre>\nordinary HTML\n</pre>",
      "<hgroup>\nordinary HTML\n</hgroup>",
      "Use ` <skill>value</skill> ` here.",
      "x < y and y > z",
      "Text before <context>value</context>",
    ];

    for (const source of sources) {
      expect(segmentChatContent(source)).toEqual([{ kind: "markdown", source }]);
    }
  });

  it("ignores custom wrappers inside fenced code, including longer closing fences", () => {
    const source = [
      "````xml",
      '<skill name="example">',
      "not a card",
      "</skill>",
      "`````",
      "",
      "~~~",
      "<context>",
      "also not a card",
      "</context>",
      "~~~",
    ].join("\n");
    expect(segmentChatContent(source)).toEqual([{ kind: "markdown", source }]);
  });

  it("does not let a closing-tag example in a Markdown fence end a block", () => {
    const source = [
      '<skill name="xml">',
      "```xml",
      "</skill>",
      "```",
      "still in the skill",
      "</skill>",
    ].join("\n");
    const xml = segmentChatContent(source).find((segment) => segment.kind === "xml");
    expect(xml).toMatchObject({
      kind: "xml",
      block: { body: "```xml\n</skill>\n```\nstill in the skill\n" },
    });
  });

  it("leaves malformed or incomplete wrappers untouched", () => {
    const sources = [
      "<skill>\nmissing close",
      "<skill>\n</context>",
      "<skill name=no-quotes>\nbody\n</skill>",
      '<skill name="one" name="two">\nbody\n</skill>',
      "<1invalid>\nbody\n</1invalid>",
      "<context>trailing</context> text",
      "    <context>indented code</context>",
    ];

    for (const source of sources) {
      expect(segmentChatContent(source)).toEqual([{ kind: "markdown", source }]);
    }
  });
});

type Segments = ReturnType<typeof segmentChatContent>;

function reconstruct(segments: Segments): string {
  return segments.map((segment) => segment.kind === "markdown" ? segment.source : segment.block.raw).join("");
}

describe("skill references", () => {
  const block: XmlContentBlock = {
    tagName: "promi:skill",
    attributes: [
      { name: "name", value: "model-vault" },
      { name: "location", value: "/home/user/.promi/skills/model-vault/SKILL.md" },
    ],
    body: "# Model Vault\n\nLong instructions that stay in the file viewer.",
    raw: "<promi:skill>...</promi:skill>",
  };

  it("renders as a compact file action without expanding the skill body", () => {
    const markup = renderToStaticMarkup(createElement(CanvasActionsProvider, {
      value: {
        sessionId: "chat-a",
        open: () => undefined,
        openPath: () => undefined,
        replace: () => undefined,
      },
      children: createElement(XmlContent, { block }),
    }));

    expect(markup).toContain("<button");
    expect(markup).toContain("model-vault");
    expect(markup).not.toContain("Long instructions");
  });

  it("opens only an absolute SKILL.md location", () => {
    expect(skillFilePath(block)).toBe("/home/user/.promi/skills/model-vault/SKILL.md");
    expect(skillFilePath({
      ...block,
      attributes: [{ name: "location", value: "relative/SKILL.md" }],
    })).toBeUndefined();
    expect(skillFilePath({
      ...block,
      attributes: [{ name: "location", value: "/tmp/not-a-skill.txt" }],
    })).toBeUndefined();
  });
});

describe("attachment references", () => {
  it("renders extracted file content as a compact attachment card", () => {
    const block: XmlContentBlock = {
      tagName: "promi:attachment",
      attributes: [
        { name: "name", value: "forecast.xlsx" },
        { name: "kind", value: "spreadsheet" },
        { name: "untrusted", value: "true" },
      ],
      body: "Sheet: Forecast\nRegion\tValue",
      raw: '<promi:attachment name="forecast.xlsx" kind="spreadsheet" untrusted="true">Sheet: Forecast</promi:attachment>',
    };
    const markup = renderToStaticMarkup(createElement(XmlContent, { block }));
    expect(markup).toContain('data-semantic-id="attachment-reference"');
    expect(markup).toContain("forecast.xlsx");
    expect(markup).toContain("spreadsheet");
    expect(markup).not.toContain("Region");
  });
});

describe("review set references", () => {
  const block: XmlContentBlock = {
    tagName: "promi:review-set",
    attributes: [
      { name: "path", value: "/home/user/.promi/state/reviews.sqlite" },
      { name: "set", value: "00000000-0000-4000-8000-000000000123" },
    ],
    body: "Reviews",
    raw: '<promi:review-set path="/home/user/.promi/state/reviews.sqlite" set="00000000-0000-4000-8000-000000000123">Reviews</promi:review-set>',
  };

  it("segments the standalone reference from its surrounding user message", () => {
    const source = `Check this review set for the comments I added.\n\n${block.raw}`;
    expect(segmentChatContent(source)).toMatchObject([
      { kind: "markdown", source: "Check this review set for the comments I added.\n\n" },
      { kind: "xml", block: { tagName: "promi:review-set", body: "Reviews" } },
    ]);
  });

  it("renders a validated review set as a purpose-built reference", () => {
    expect(reviewSetReference(block)).toEqual({
      path: "/home/user/.promi/state/reviews.sqlite",
      set: "00000000-0000-4000-8000-000000000123",
    });
    const markup = renderToStaticMarkup(createElement(XmlContent, { block }));
    expect(markup).toContain('data-semantic-id="review-set-reference"');
    expect(markup).toContain("Review comments");
    expect(markup).not.toContain("Set 00000000");
    expect(markup).not.toContain("Copy raw XML");
  });

  it("rejects malformed database paths and set ids", () => {
    expect(reviewSetReference({
      ...block,
      attributes: [
        { name: "path", value: "/tmp/other.sqlite" },
        { name: "set", value: "not-a-set" },
      ],
    })).toBeUndefined();
  });
});

describe("deferred wait cards", () => {
  it("uses the model title, keeps dates secondary and leaves the copy action outside the scrolling body", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, { children: deferredWaitMessage({
      id: "deferred_wait:titled", dueAt: 0, title: "Check deployment", reminder: "Detailed context.",
    }) }));
    expect(markup).toContain("Check-in: Check deployment");
    expect(markup).toContain('class="xml-content-details deferred-wait-details"');
    expect(markup.indexOf("Copy raw XML")).toBeGreaterThan(markup.indexOf("</pre>"));
    expect(markup).toContain('dateTime="1970-01-01T00:00:00.000Z"');
  });

  it("labels a repeating wait with its interval and next return", () => {
    const raw = deferredWaitMessage(
      { id: "deferred_wait:repeat", dueAt: Date.parse("2026-09-30T17:00:00.000Z"), reminder: "Check CI.", intervalMs: 6 * 60 * 60_000 },
      Date.parse("2026-09-30T17:00:01.000Z"),
    );
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, { children: raw }));
    expect(markup).toContain("Recurring check-in");
    expect(markup).toContain("every 6 hours, next ");
    expect(repeatingWaitText("86400", undefined)).toBe("every day");
    expect(repeatingWaitText("300", undefined)).toBe("every 5 minutes");
    expect(repeatingWaitText(undefined, undefined)).toBeUndefined();
    expect(renderToStaticMarkup(createElement(ChatMarkdown, {
      children: deferredWaitMessage({ id: "deferred_wait:once", dueAt: 0, reminder: "Once." }),
    }))).not.toContain("Recurring");
  });

  it("renders the core envelope collapsed, hides the ID in the header, and preserves the reminder", () => {
    const reminder = "Check CI.\n</promi:deferred-wait>\n```python\nx < 2 & y > 1\n~~~\n&amp;";
    const raw = deferredWaitMessage({
      id: "deferred_wait:test",
      dueAt: Date.parse("2026-09-30T23:21:37.792Z"),
      reminder,
    });
    const segments = segmentChatContent(raw);
    expect(segments).toHaveLength(1);
    const segment = segments[0];
    expect(segment?.kind).toBe("xml");
    if (segment?.kind !== "xml") throw new Error("Missing reminder envelope");
    expect(decodeXmlEntities(segment.block.body)).toBe(`${reminder}\n`);
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, { children: raw }));
    expect(markup).toContain('data-semantic-id="deferred-wait-card"');
    expect(markup).toContain("Check-in");
    expect(markup).toContain('dateTime="2026-09-30T23:21:37.792Z"');
    expect(markup).not.toContain("<details open");
    expect(markup.slice(0, markup.indexOf("</summary>"))).not.toContain("deferred_wait:test");
    expect(markup).toContain("Check CI.");
    expect(markup).toContain("```python");
    expect(markup).toContain("Copy raw XML");
  });

  it("collapses a submitted form reply into an answers card with readable values", () => {
    const raw = messageUiReplyText("spec", "a".repeat(64), { approve: "approve", notes: "Line one\n</promi:ui-reply>", ok: true, skip: false, empty: "" });
    expect(segmentChatContent(raw)).toHaveLength(1);
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, { children: raw }));
    expect(markup).toContain('data-semantic-id="ui-reply-card"');
    expect(markup).not.toContain("<details open");
    expect(markup).toContain("Answers submitted");
    expect(markup).toContain("5 answers");
    expect(markup).toContain("<dt>notes</dt><dd>Line one\n&lt;/promi:ui-reply&gt;</dd>");
    expect(markup).toContain("<dt>ok</dt><dd>Yes</dd>");
    expect(markup).toContain("<dt>skip</dt><dd>No</dd>");
    expect(markup.slice(0, markup.indexOf("</summary>"))).not.toContain("a".repeat(64));
    expect(renderToStaticMarkup(createElement(ChatMarkdown, { children: messageUiReplyText("spec", "a".repeat(64), { ok: true }, 'Spec & "scope"') })))
      .toContain("Spec &amp; &quot;scope&quot; · 1 answer");
    const malformed = renderToStaticMarkup(createElement(ChatMarkdown, { children: `<promi:ui-reply form="spec" answer="${"a".repeat(64)}">\nnot json\n</promi:ui-reply>` }));
    expect(malformed).toContain('data-semantic-id="xml-content-card"');
  });

  it("does not crash on an invalid scheduled time", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, {
      children: '<promi:deferred-wait scheduled-for="invalid">\nCheck CI.\n</promi:deferred-wait>',
    }));
    expect(markup).toContain("Reminder is due");
    expect(markup).not.toContain("Invalid Date");
  });
});

describe("XML host registry", () => {
  it("rejects duplicate names", () => {
    const entry = xmlContentRegistry.get("promi:skill");
    if (!entry) throw new Error("Missing skill registration");
    expect(() => createXmlContentRegistry([entry, entry])).toThrow("Duplicate XML content name");
  });

  it("keeps old tags and notification-shaped text generic, without host authority", () => {
    for (const name of ["skill", "attachment", "review-set", "deferred-wait", "model-message", "notification-review", "promi:model-message", "promi:notification-review", "unknown:card"]) {
      const raw = `<${name}>opaque body</${name}>`;
      const segment = segmentChatContent(raw)[0];
      if (segment?.kind !== "xml") throw new Error("Missing generic envelope");
      const markup = renderToStaticMarkup(createElement(XmlContent, { block: segment.block }));
      expect(markup).toContain('data-semantic-id="xml-content-card"');
      expect(markup).toContain("opaque body");
      expect(skillFilePath(segment.block)).toBeUndefined();
      expect(reviewSetReference(segment.block)).toBeUndefined();
    }
  });

  it("does not grant reference behavior to old tags with otherwise valid attributes", () => {
    for (const raw of [
      '<skill name="example" location="/tmp/example/SKILL.md">instructions</skill>',
      '<review-set path="/tmp/reviews.sqlite" set="00000000-0000-4000-8000-000000000123">Reviews</review-set>',
      '<attachment name="example.txt" kind="text" untrusted="true">data</attachment>',
      '<deferred-wait scheduled-for="1970-01-01T00:00:00.000Z" title="Old reminder">reminder</deferred-wait>',
    ]) {
      const segment = segmentChatContent(raw)[0];
      if (segment?.kind !== "xml") throw new Error("Missing old envelope");
      expect(renderToStaticMarkup(createElement(XmlContent, { block: segment.block })))
        .toContain('data-semantic-id="xml-content-card"');
      expect(skillFilePath(segment.block)).toBeUndefined();
      expect(reviewSetReference(segment.block)).toBeUndefined();
    }
  });

  it("falls back safely for unrecognized and invalid attributes", () => {
    for (const raw of [
      '<promi:skill location="relative/SKILL.md">instructions</promi:skill>',
      '<promi:skill name="example" unexpected="value">instructions</promi:skill>',
      '<promi:attachment size="invalid">data</promi:attachment>',
      '<promi:review-set path="/tmp/reviews.sqlite" set="invalid">Reviews</promi:review-set>',
      '<promi:deferred-wait unexpected="value">reminder</promi:deferred-wait>',
    ]) {
      const segment = segmentChatContent(raw)[0];
      if (segment?.kind !== "xml") throw new Error("Missing invalid envelope");
      expect(renderToStaticMarkup(createElement(XmlContent, { block: segment.block })))
        .toContain('data-semantic-id="xml-content-card"');
    }
  });

  it("preserves opaque namespaced bodies and requires matching qualified closing names", () => {
    const body = "<attachment>not a child card</attachment>\n**raw Markdown**\n";
    const raw = `<promi:skill name="example">\n${body}</promi:skill>`;
    expect(segmentChatContent(raw)).toMatchObject([{ kind: "xml", block: { tagName: "promi:skill", body, raw } }]);
    const mismatch = '<promi:skill>\nbody\n</skill>';
    expect(segmentChatContent(mismatch)).toEqual([{ kind: "markdown", source: mismatch }]);
  });

  it("preserves untitled fallback only through the namespaced reminder card", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, { children: "<promi:deferred-wait>Reminder</promi:deferred-wait>" }));
    expect(markup).toContain('data-semantic-id="deferred-wait-card"');
    expect(markup).toContain("Check-in");
    expect(markup).toContain("Reminder is due");
  });
});

describe("Markdown equations", () => {
  it("renders bracket-delimited display equations with KaTeX", () => {
    const expression = "0.9(+0.1)+0.1(-0.9)=0";
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, {
      children: `Before\n\n\\[\n${expression}\n\\]\n\nAfter`,
    }));

    expect(markup).toContain('class="markdown-math markdown-math-display"');
    expect(markup).toContain('class="katex-display"');
    expect(markup).toContain(`<annotation encoding="application/x-tex">${expression}</annotation>`);
    expect(markup).not.toContain("\\[");
    expect(markup).not.toContain("\\]");
  });

  it("also renders conventional double-dollar display equations", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, {
      children: "$$x^2 + y^2 = z^2$$",
    }));

    expect(markup).toContain('class="katex-display"');
    expect(markup).toContain("x^2 + y^2 = z^2");
  });

  it("renders bracket-delimited inline equations", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, {
      children: "The value \\(x^2 + y_1\\) is positive.",
    }));

    expect(markup).toContain('class="markdown-math markdown-math-inline"');
    expect(markup).toContain('<annotation encoding="application/x-tex">x^2 + y_1</annotation>');
    expect(markup).not.toContain("\\(");
    expect(markup).not.toContain("\\)");
  });

  it("does not interpret dollar-delimited currency or equations", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, {
      children: "It went from $5 to $10, while $x$ stayed literal.",
    }));

    expect(markup).not.toContain("markdown-math");
    expect(markup).toContain("$5 to $10");
    expect(markup).toContain("$x$");
  });

  it("leaves inline math syntax inside code unchanged", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, {
      children: "`\\(inline\\)`\n\n```text\n\\(fenced\\)\n```",
    }));

    expect(markup).not.toContain("markdown-math");
    expect(markup).toContain("\\(inline\\)");
    expect(markup).toContain("\\(fenced\\)");
  });

  it("leaves incomplete equations as ordinary Markdown text", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, {
      children: "\\[\nx + y",
    }));

    expect(markup).not.toContain("markdown-math");
    expect(markup).toContain("x + y");
  });
});

describe("Markdown code highlighting", () => {
  it("highlights fenced code with its declared highlight.js language", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, {
      children: "```javascript\nconst message = 'hello';\n```",
    }));

    expect(markup).toContain('data-lang="javascript"');
    expect(markup).toContain("hljs-keyword");
    expect(markup).toContain("hljs-string");
  });
});

describe("Markdown tables", () => {
  it("scrolls sideways and keeps names and code paths on one line while prose wraps", () => {
    const markup = renderToStaticMarkup(createElement(ChatMarkdown, {
      children: [
        "| Term | What it is | Where |",
        "| --- | --- | ---: |",
        "| MinizordConfig | Pydantic config for a run: model client, tool set, max turns and timeouts. | `fax/minizord/graders/rubric_grader.py` |",
      ].join("\n"),
    }));

    expect(markup).toMatch(/^<div class="markdown-table" data-semantic-id="markdown-table"><table>/);
    expect(markup).toContain('<th data-wrap="nowrap">Term</th>');
    expect(markup).toContain('<td data-wrap="nowrap">MinizordConfig</td>');
    expect(markup).toContain('<td data-wrap="prose">Pydantic config');
    expect(markup).toContain('<td style="text-align:right" data-wrap="nowrap"><code>fax/minizord/graders/rubric_grader.py</code></td>');
  });

  it("wraps a cell once its text outside inline code is longer than a short label", () => {
    expect(markdownTableCellWrap(MARKDOWN_TABLE_SHORT_CELL_LENGTH)).toBe("nowrap");
    expect(markdownTableCellWrap(MARKDOWN_TABLE_SHORT_CELL_LENGTH + 1)).toBe("prose");
  });
});

describe("prepareChatMarkdown", () => {
  it("makes local file URLs available to the in-app link renderer", () => {
    expect(
      prepareChatMarkdown(
        "[Open file](file:///Users/example/.agents/workspace/example%20file.html)",
      ),
    ).toBe("[Open file](/Users/example/.agents/workspace/example%20file.html)");
    expect(prepareChatMarkdown("[Open file](file://localhost/tmp/example.txt)")).toBe(
      "[Open file](/tmp/example.txt)",
    );
  });

  it("does not rewrite web or remote file destinations", () => {
    expect(prepareChatMarkdown("[Docs](https://example.com/docs)")).toBe(
      "[Docs](https://example.com/docs)",
    );
    expect(prepareChatMarkdown("[Remote](file://server/share/file.txt)")).toBe(
      "[Remote](file://server/share/file.txt)",
    );
  });
});

describe("isExternalChatLink", () => {
  it("recognizes web links that should open in a new tab", () => {
    expect(isExternalChatLink("https://example.com/docs")).toBe(true);
    expect(isExternalChatLink("HTTP://example.com/docs")).toBe(true);
    expect(isExternalChatLink("//example.com/docs")).toBe(true);
  });

  it("keeps local, relative, fragment, and non-web links in the current context", () => {
    expect(isExternalChatLink("/tmp/example.txt")).toBe(false);
    expect(isExternalChatLink("docs/example.html")).toBe(false);
    expect(isExternalChatLink("#section")).toBe(false);
    expect(isExternalChatLink("mailto:person@example.com")).toBe(false);
    expect(isExternalChatLink(undefined)).toBe(false);
  });
});

describe("localFilePath", () => {
  it("recognizes and decodes absolute paths only", () => {
    expect(localFilePath("/Users/example/example%20file.html")).toBe(
      "/Users/example/example file.html",
    );
    expect(localFilePath("https://example.com/file.html")).toBeUndefined();
    expect(localFilePath("relative/file.html")).toBeUndefined();
  });

  it("opens line-linked paths as files while preserving other hash characters", () => {
    expect(localFilePath("/tmp/blobheart.py#L1858")).toBe("/tmp/blobheart.py");
    expect(localFilePath("/tmp/blobheart.py#L1858-L1862")).toBe("/tmp/blobheart.py");
    expect(localFilePath("/tmp/notes#draft.txt")).toBe("/tmp/notes#draft.txt");
  });
});
