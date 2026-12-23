import type { ThinkingLevel } from "@promi/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { groupModelOptions } from "../ModelOptionList.js";
import {
  ModelSelector,
  resolveModelSelection,
  supportsReasoning,
  thinkingLevelLabel,
} from "./model-selector.js";

describe("supportsReasoning", () => {
  it("only exposes the level picker when the model advertises a reasoning level", () => {
    expect(supportsReasoning([])).toBe(false);
    expect(supportsReasoning(["off"])).toBe(false);
    expect(supportsReasoning(["off", "minimal", "high"])).toBe(true);
    expect(supportsReasoning(["low", "high"])).toBe(true);
  });

  it("uses compact human-readable labels for every protocol level", () => {
    const levels: ThinkingLevel[] = [
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ];

    expect(levels.map(thinkingLevelLabel)).toEqual([
      "Off",
      "Minimal",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Maximum",
    ]);
  });

  it("resolves compatible thinking levels consistently across selector variants", () => {
    const models = [{
      provider: "test",
      id: "reasoning",
      name: "Reasoning",
      authenticated: true,
      supportedThinkingLevels: ["off", "medium"] as ThinkingLevel[],
    }];

    expect(resolveModelSelection(models, "test/reasoning", "high")).toMatchObject({
      selectedThinkingLevel: "off",
      thinkingLevelSupported: false,
      displayedThinkingLevels: ["high", "off", "medium"],
    });
    expect(resolveModelSelection(models, "test/reasoning", "medium")).toMatchObject({
      selectedThinkingLevel: "medium",
      thinkingLevelSupported: true,
      displayedThinkingLevels: ["off", "medium"],
    });
  });
});

describe("compact custom picker", () => {
  it("keeps optional ranked content out of the closed compact trigger and field pickers", () => {
    const props = { models: [{ provider: "test", id: "reasoning", name: "Reasoning", authenticated: true, supportedThinkingLevels: ["high" as const] }], modelRef: "test/reasoning", thinkingLevel: "high" as const, onModelChange: () => {}, onThinkingChange: () => {}, summaryHeader: createElement("div", null, "ranked-slider-popup-only") };
    const compact = renderToStaticMarkup(createElement(ModelSelector, props));
    expect(compact).toContain('data-has-summary-header="true"');
    expect(compact).toContain("model-control-trigger");
    expect(compact).not.toContain("ranked-slider-popup-only");
    const fields = renderToStaticMarkup(createElement(ModelSelector, { ...props, variant: "fields" }));
    expect(fields).not.toContain("ranked-slider-popup-only");
    expect(fields).not.toContain("data-has-summary-header");
    const lazy = renderToStaticMarkup(createElement(ModelSelector, { ...props, collapseSummaryRows: true, summaryHeader: () => createElement("div", null, "lazy-header") }));
    expect(lazy).toContain('data-has-summary-header="true"');
    expect(lazy).not.toContain("lazy-header");
  });
  it("shows a stale effort and unavailable reference honestly without repairing either during render", () => {
    const models = [{ provider: "test", id: "plain", name: "Plain", authenticated: true, supportedThinkingLevels: ["off" as const] }];
    let changes = 0;
    const props = { models, thinkingLevel: "high" as const, onModelChange: () => { changes++; }, onThinkingChange: () => { changes++; } };
    expect(renderToStaticMarkup(createElement(ModelSelector, { ...props, modelRef: "test/plain" }))).toContain("High · Unsupported");
    const unavailable = renderToStaticMarkup(createElement(ModelSelector, { ...props, modelRef: "removed/model" }));
    expect(unavailable).toContain("removed/model");
    expect(unavailable).toContain("Unavailable");
    expect(changes).toBe(0);
  });
});

describe("groupModelOptions", () => {
  it("groups models by alphabetized provider while preserving provider model order", () => {
    const groups = groupModelOptions([
      {
        provider: "zeta",
        id: "zeta-1",
        name: "Zeta One",
        authenticated: true,
        supportedThinkingLevels: ["off"],
      },
      {
        provider: "alpha",
        id: "alpha-2",
        name: "Alpha Two",
        authenticated: true,
        supportedThinkingLevels: ["off"],
      },
      {
        provider: "alpha",
        id: "alpha-1",
        name: "Alpha One",
        authenticated: false,
        supportedThinkingLevels: ["off"],
      },
    ]);

    expect(groups.map((group) => group.provider)).toEqual(["alpha", "zeta"]);
    expect(groups[0]?.models.map((model) => model.id)).toEqual(["alpha-2", "alpha-1"]);
  });
});
