import { describe, expect, it } from "vitest";

import { personalizationPreview } from "./personalization-preview.js";

describe("personalization preview", () => {
  it("summarizes notes without front matter, headings or Markdown markup", () => {
    expect(personalizationPreview([
      "---",
      "name: Ari",
      "---",
      "# Ari",
      "",
      "Aryan Mann prefers to be called **Ari**.",
      "## Work",
      "- Works on the [agent harness](https://example.com) in `apiary`.",
    ].join("\n"))).toBe("Aryan Mann prefers to be called Ari. Works on the agent harness in apiary.");
  });

  it("is empty for blank files and truncates long notes on a word boundary", () => {
    expect(personalizationPreview("# Only a heading\n\n")).toBe("");
    const preview = personalizationPreview("word ".repeat(100));
    expect(preview.length).toBeLessThanOrEqual(181);
    expect(preview.endsWith("word…")).toBe(true);
  });
});
