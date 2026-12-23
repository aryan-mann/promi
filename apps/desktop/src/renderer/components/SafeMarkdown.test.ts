import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SafeMarkdown } from "./SafeMarkdown.js";
import { CodeHighlighted } from "./CodeHighlighted.js";

const render = (children: string) => renderToStaticMarkup(createElement(SafeMarkdown, { children }));

describe("shared Markdown safety and incremental content", () => {
  it("never executes raw HTML or script links, including in table previews", () => {
    const html = render('| Content |\n| --- |\n| <img src=x onerror=alert(1)> [click](javascript:alert%281%29) |');
    expect(html).toContain("<table>");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('node="');
  });

  it("renders growing and completed fences without dropping or executing their content", () => {
    for (const ending of ["", "\n```", "\n```\n\nAfter"]) {
      const html = render('Before\n\n```javascript\nconst value = "<script>";' + ending);
      expect(html).toContain("Before");
      expect(html).toContain("hljs-keyword");
      expect(html).toContain("&lt;script&gt;");
      expect(html).not.toContain("<script>");
      if (ending.endsWith("After")) expect(html).toContain("After");
    }
  });

  it("keeps unknown languages escaped and inline code literal", () => {
    const html = render('`<img>`\n\n```unknown-language\n<script>alert(1)</script>\n```');
    expect(html).toContain("<code>&lt;img&gt;</code>");
    expect(html).toContain('data-lang="plaintext"');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });

  it("also escapes tool code output", () => {
    const html = renderToStaticMarkup(createElement(CodeHighlighted, { code: '<img onerror="alert(1)">', language: "unknown" }));
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
  });

  it("keeps KaTeX trust disabled", () => {
    const html = render('\\(\\href{javascript:alert(1)}{click}\\)');
    expect(html).toContain("markdown-math");
    expect(html).not.toContain('href="javascript:');
  });
});
