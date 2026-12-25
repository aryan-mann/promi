import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Markdown } from "./markdown.js";

function render(children: string) {
  return renderToStaticMarkup(createElement(Markdown, { className: "text-sm", children }));
}

describe("sandbox Markdown", () => {
  it("renders GFM, readable code and the supplied class", () => {
    const html = render([
      "# Results", "", "- [x] ~~Old~~ **Updated**", "", "| Name | Score |", "| --- | ---: |", "| A | 42 |",
      "", "```html", "<button>Example</button>", "```",
    ].join("\n"));
    expect(html).toContain('class="text-sm"');
    expect(html).toContain("<h1>Results</h1>");
    expect(html).toContain("<del>Old</del> <strong>Updated</strong>");
    expect(html).toMatch(/<input [^>]*disabled/u);
    expect(html).toContain('<div class="md-table"><table>');
    expect(html).toContain('text-align:right');
    expect(html).toContain("<pre><code>&lt;button&gt;Example&lt;/button&gt;");
  });

  it("drops raw markup and all targets while preserving link labels and image descriptions", () => {
    const html = render([
      "[Web](https://example.org) [File](/local/file) [Open](promi://start.md) [Bad](javascript:void)",
      "![Description](https://example.org/picture.png) ![File image](/local/pic.png)",
      "", "<img src='https://example.org/raw.png'>", "", "<script>unwanted()</script>",
      "", "<promi:ui>hello</promi:ui>",
    ].join("\n"));
    expect(html).toContain("Web File Open Bad");
    expect(html).toContain("Description");
    expect(html).toContain("File image");
    expect(html).not.toMatch(/<(?:a|img|script|promi:ui)\b|example\.org|\/local\/|javascript:|promi:\/\/|unwanted/u);
  });

  it("matches inline, bracket and double-dollar math while leaving prices and code literal", () => {
    const html = render([
      "Price $5 to $10. $x$ stays literal. Equation \\(x^2\\).", "", "\\[", "a+b", "\\]", "", "$$c^2$$",
      "", "`\\(sample\\)`", "", "~~~", "\\(sample\\)", "$$x$$", "~~~",
    ].join("\n"));
    expect(html).toContain("$5 to $10. $x$ stays literal.");
    expect(html).toContain('<annotation encoding="application/x-tex">x^2</annotation>');
    expect(html.match(/class="katex-display"/gu)).toHaveLength(2);
    expect(html).toContain("<code>\\(sample\\)</code>");
    expect(html).toContain("<pre><code>\\(sample\\)\n$$x$$");
  });

  it("does not turn math into a link or image, and skips oversized math", () => {
    const html = render(String.raw`\(\href{https://example.org}{Click}\) and \(\includegraphics{example.png}\)`);
    expect(html).toContain('class="katex"');
    expect(html).not.toMatch(/<(?:a|img)\b|\s(?:href|src)=/u);
    const oversized = render("$$" + "x".repeat(10_001) + "$$");
    expect(oversized).not.toContain('class="katex"');
    expect(oversized).toContain("<code>");
  });
});
