import { formatPromptContext, formatSentPicks } from "@promi/protocol";
import { expect, it } from "vitest";
import { searchSnippet } from "../src/core/chats/service/history.js";

it("centers a bounded snippet on a visible hit even after a hidden metadata term", () => {
  const picks = formatSentPicks([
    { source: "Assistant reply d-40-0", location: "Paragraph 1", text: "long ".repeat(200), comment: "" },
    { source: "/private/Home.html", location: "#hidden", text: "Highlighted passage", comment: "Needs contrast" },
  ]);
  const text = `${picks}\n\n<promi:attachment name="notes.pdf" path="/private/upload" />`;
  for (const term of ["home.html", "highlighted", "contrast", "notes.pdf"]) {
    const snippet = searchSnippet({ role: "user", text }, ["#hidden", term]);
    expect(snippet.length).toBeLessThanOrEqual(240);
    expect(snippet.toLowerCase()).toContain(term);
    expect(snippet).not.toMatch(/promi:|private|#hidden|d-40-0/);
  }
});

it("never falls back to the raw wrapper for a metadata-only match and leaves model results unchanged", () => {
  const text = formatPromptContext("survey", "Internal instructions", "Ask the team");
  expect(searchSnippet({ role: "user", text }, ["internal"])).toBe("/survey: Ask the team");
  expect(searchSnippet({ role: "user", text }, ["internal"], true)).toBe(text);
  expect(searchSnippet({ role: "assistant", text }, ["internal"])).toBe(text);
});
