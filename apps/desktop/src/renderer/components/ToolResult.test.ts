import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ToolResult } from "./ToolResult.js";

function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`Missing CSS rule ${selector}`);
  return css.slice(start, css.indexOf("}", start));
}

describe("tool results", () => {
  it("puts every part of a result in one focusable scroll box", () => {
    const html = renderToStaticMarkup(createElement(ToolResult, {
      result: { content: [{ type: "text", text: "first" }, { type: "image" }, { type: "text", text: "second" }] },
    }));

    expect(html).toMatch(/^<span class="tool-label">Result<\/span><div class="tool-result"[^>]*tabindex="0">/);
    expect(html).toContain("<pre>first</pre><span>Image result</span><pre>second</pre></div>");
  });

  it("shows a script's output blocks one at a time behind tabs named after their tools", () => {
    const result = {
      content: [
        { type: "text", text: "Script completed\nWall time 0.4 seconds\nOutput:\n" },
        { type: "text", text: "first" },
        { type: "text", text: "second" },
      ],
      details: { outputTools: ["threads_read", null] },
    };
    const html = renderToStaticMarkup(createElement(ToolResult, { result, tabbed: true }));
    expect(html).toContain('<span class="tool-result-summary">Script completed · Wall time 0.4 seconds</span>');
    expect(html).toContain('role="tablist"');
    expect(html.match(/role="tab"/g)).toHaveLength(2);
    expect(html).toMatch(/aria-selected="true"[^>]*>threads_read<\/button>/);
    expect(html).toMatch(/aria-selected="false"[^>]*>2<\/button>/);
    expect(html).toContain("<pre>first</pre>");
    expect(html).not.toContain("<pre>second</pre>");
    expect(html).not.toContain("Wall time 0.4 seconds\n");
    // One block, or a tool that is not a script, keeps the single box.
    const single = { content: [result.content[0]!, result.content[1]!] };
    expect(renderToStaticMarkup(createElement(ToolResult, { result: single, tabbed: true }))).not.toContain("tablist");
    expect(renderToStaticMarkup(createElement(ToolResult, { result }))).not.toContain("tablist");
  });

  it("caps the result box at 800px and scrolls it, instead of capping each part", () => {
    const css = readFileSync(join(import.meta.dirname, "../styles.css"), "utf8");
    const box = rule(css, ".tool-result");
    expect(box).toContain("max-height: 800px;");
    expect(box).toContain("overflow: auto;");
    const part = rule(css, ".tool-detail-body .tool-result pre");
    expect(part).toContain("max-height: none;");
  });
});
