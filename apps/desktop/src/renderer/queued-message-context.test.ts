import { formatPromptContext, formatSentPicks } from "@promi/protocol";
import { expect, it } from "vitest";
import { conversationTurnCosts } from "./conversation-costs.js";
import { queuedEditParts, queuedEditText } from "./queued-message-edit.js";

const picks = formatSentPicks([{ source: "Assistant reply d-1-0", location: "Paragraph 1", text: "Excerpt", comment: "Keep" }]);
const attachment = '<promi:attachment name="mock.png" path="/private/upload" inline-image="0" />';

it("keeps every block, separator and untouched prose byte when editing around context", () => {
  const source = ["First", picks, attachment, "Second", picks].join("\r\n\r\n");
  const parts = queuedEditParts(source);
  expect(queuedEditText(parts)).toBe(source);
  expect(parts.filter(part => part.kind === "text").map(part => part.value)).toEqual(["First", "Second"]);
  const updated = parts.map(part => part.kind === "text" && part.value === "Second" ? { ...part, value: "Changed" } : part);
  expect(queuedEditText(updated)).toBe(source.replace("Second", "Changed"));
});

it("adds prose to context alone without changing the initial value or exposing fenced examples as context", () => {
  const source = `${picks}\n\n${attachment}`;
  const parts = queuedEditParts(source);
  expect(queuedEditText(parts)).toBe(source);
  expect(queuedEditText(parts.map(part => part.kind === "note" ? { ...part, value: "Go" } : part))).toBe(`${source}\n\nGo`);
  const example = "```\n" + source + "\n```";
  expect(queuedEditParts(example)).toEqual([{ kind: "text", value: example }]);
});

it("does not overwrite other context when editing an original template", () => {
  const template = formatPromptContext("summarize", "Detailed instructions", "Brief");
  const parts = queuedEditParts(`${template}\n\n${picks}`);
  expect(parts[0]).toEqual({ kind: "template", value: template, label: "/summarize: Brief" });
  const replacement = formatPromptContext("summarize", "Changed instructions", "Short");
  expect(queuedEditText(parts.map(part => part.kind === "template" ? { ...part, value: replacement } : part)))
    .toBe(`${replacement}\n\n${picks}`);
});

it("projects usage labels before shortening and across separate user content parts", () => {
  const turns = conversationTurnCosts([
    { id: "user", role: "user", timestamp: 1, content: [{ type: "text", text: picks }, { type: "text", text: `Change this\n\n${attachment}` }] },
    { id: "reply", role: "assistant", timestamp: 2, model: { provider: "test", id: "test" }, content: [], status: "complete", stopReason: "stop",
      usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { total: 1, input: 1, output: 0, cacheRead: 0, cacheWrite: 0 } } },
  ]);
  expect(turns[0]?.prompt).toBe("1 pick Change this mock.png");
});
