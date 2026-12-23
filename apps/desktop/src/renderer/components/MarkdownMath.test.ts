import katex from "katex";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as codeHighlighting from "../code-highlighting.js";
import { highlightCodeCached, MarkdownCode, MarkdownMath, renderMath } from "./MarkdownMath.js";
import { SafeMarkdown } from "./SafeMarkdown.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MarkdownMath and highlight caching", () => {
  it("caches KaTeX output per expression and display mode with bounded LRU eviction", () => {
    const spy = vi.spyOn(katex, "renderToString");
    const first = renderMath("a^2 + b^2 = c^2", true);
    const second = renderMath("a^2 + b^2 = c^2", true);
    const inline = renderMath("a^2 + b^2 = c^2", false);

    expect(second).toBe(first);
    expect(inline).not.toBe(first);
    expect(spy).toHaveBeenCalledTimes(2);

    // Fill past the 256-entry LRU limit while refreshing the oldest kept item.
    const hotExpr = "x_{\\text{hot}}";
    renderMath(hotExpr, false);
    const coldExpr = "x_{\\text{cold}}";
    renderMath(coldExpr, false);
    for (let index = 0; index < 255; index += 1) {
      if (index === 100) renderMath(hotExpr, false);
      renderMath(`y_{${index}}`, false);
    }

    const callsBeforeChecks = spy.mock.calls.length;
    renderMath(hotExpr, false);
    expect(spy.mock.calls.length).toBe(callsBeforeChecks);

    renderMath(coldExpr, false);
    expect(spy.mock.calls.length).toBe(callsBeforeChecks + 1);
  });

  it("caches highlighted code using normalized language keys and bounded LRU eviction", () => {
    const spy = vi.spyOn(codeHighlighting, "highlightCode");
    const tsCode = "const answer: number = 42;";

    const fromAlias = highlightCodeCached(tsCode, "ts");
    const fromCanonical = highlightCodeCached(tsCode, "typescript");
    expect(fromCanonical).toBe(fromAlias);
    expect(spy).toHaveBeenCalledTimes(1);

    const coldCode = "const cold = 0;";
    highlightCodeCached(coldCode, "js");
    for (let index = 0; index < 256; index += 1) {
      highlightCodeCached(`const n = ${index};`, "js");
    }

    const callsBeforeRecheck = spy.mock.calls.length;
    highlightCodeCached(coldCode, "javascript");
    expect(spy.mock.calls.length).toBe(callsBeforeRecheck + 1);
  });

  it("renders memoized MarkdownMath, MarkdownCode, and SafeMarkdown consistently", () => {
    const mathHtml = renderToStaticMarkup(createElement(MarkdownMath, { expression: "E = mc^2" }));
    expect(mathHtml).toContain("markdown-math-display");

    const codeHtml = renderToStaticMarkup(
      createElement(MarkdownCode, { className: "language-ts" }, "const x = 1;"),
    );
    expect(codeHtml).toContain('data-lang="typescript"');
    expect(codeHtml).toContain("hljs-keyword");

    const markdown = renderToStaticMarkup(
      createElement(SafeMarkdown, { children: "Equation \\(x + 1\\)\n\n```ts\nconst x = 1;\n```" }),
    );
    expect(markdown).toContain("markdown-math-inline");
    expect(markdown).toContain('data-lang="typescript"');
  });
});
