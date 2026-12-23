import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as WorkExpansion from "./WorkExpansion.js";
import { Reasoning } from "./Reasoning.js";

const render = (text: string) => renderToStaticMarkup(createElement(Reasoning, { text }));

describe("reasoning presentation", () => {
  it("renders a short reasoning heading as Markdown without a disclosure", () => {
    const html = render("**Inspecting the original site**");
    expect(html).toContain("<strong>Inspecting the original site</strong>");
    expect(html).toContain('data-semantic-id="short-reasoning"');
    expect(html).not.toContain("<button");
  });

  it("keeps reasoning of 200 characters or more collapsed", () => {
    expect(render("x".repeat(199))).not.toContain("<button");
    for (const length of [200, 300]) {
      const html = render("x".repeat(length));
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain("Reasoning</button>");
      expect(html).not.toContain("x".repeat(length));
    }
  });

  it("renders multiple short Markdown paragraphs inline", () => {
    const html = render("**Planning chat creation with metadata**\n\n**Preparing chat creation with initial message**");
    expect(html).toContain("<p><strong>Planning chat creation with metadata</strong></p>");
    expect(html).toContain("<p><strong>Preparing chat creation with initial message</strong></p>");
    expect(html).not.toContain("<button");
  });

  it("renders long reasoning as Markdown when expanded", () => {
    const disclosure = vi.spyOn(WorkExpansion, "useWorkDisclosure").mockReturnValue([true, () => {}]);
    try {
      const html = render(`**Planning**\n\n${"Long reasoning. ".repeat(20)}`);
      expect(html).toContain('aria-expanded="true"');
      expect(html).toContain('class="reasoning-body markdown"');
      expect(html).toContain("<p><strong>Planning</strong></p>");
      expect(html).not.toContain("**Planning**");
    } finally { disclosure.mockRestore(); }
  });

  it("ignores padding and counts Unicode code points rather than UTF-16 units", () => {
    expect(render(` \n${"🔎".repeat(199)}\n `)).toContain('data-semantic-id="short-reasoning"');
    expect(render(" \n ")).toBe("");
  });
});
