import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConversationTurnCost } from "../conversation-costs.js";
import { ChatSettingsDetails } from "./ChatSettingsDetails.js";

const turn = (cost: number): ConversationTurnCost => ({
  id: String(cost), prompt: "Compare two directions", cost,
  inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0,
});

describe("mobile chat settings usage", () => {
  it("does not report absent usage as a free conversation or an empty context", () => {
    const html = renderToStaticMarkup(createElement(ChatSettingsDetails, { model: null, costHistory: [] }));
    expect(html).toContain('data-state="empty"');
    expect(html).toContain('data-state="unknown"');
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain("Context 0% used");
  });

  it("keeps recorded zero cost distinct from unknown cost and aggregates all turns", () => {
    const free = renderToStaticMarkup(createElement(ChatSettingsDetails, { model: null, costHistory: [turn(0)] }));
    expect(free).toContain("$0.00");
    expect(free).not.toContain('data-state="empty"');
    const paid = renderToStaticMarkup(createElement(ChatSettingsDetails, { model: null, costHistory: [turn(0.1), turn(0.2)],
      contextUsage: { tokens: 120, contextWindow: 1000, percent: 12 } }));
    expect(paid).toContain("$0.30");
    expect(paid).toContain("Context 12% used");
  });

  it("preserves unknown post-compaction usage and bounds an overfull context", () => {
    const unknown = renderToStaticMarkup(createElement(ChatSettingsDetails, { model: null, costHistory: [],
      contextUsage: { tokens: null, contextWindow: 1000, percent: null } }));
    expect(unknown).toContain("Context usage available after the next response");
    expect(unknown).not.toContain("Context 0% used");
    const full = renderToStaticMarkup(createElement(ChatSettingsDetails, { model: null, costHistory: [],
      contextUsage: { tokens: 1200, contextWindow: 1000, percent: 120 } }));
    expect(full).toContain("Context 100% used");
  });
});
