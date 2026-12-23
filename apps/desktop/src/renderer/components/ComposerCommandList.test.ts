import { describe, expect, it } from "vitest";

import { commandSelectionScrollDelta } from "./ComposerCommandList.js";

describe("composer selected command visibility", () => {
  const viewport = { top: 100, bottom: 300 };

  it("leaves fully visible selections and exact edges alone", () => {
    expect(commandSelectionScrollDelta(viewport, { top: 150, bottom: 200 })).toBe(0);
    expect(commandSelectionScrollDelta(viewport, viewport)).toBe(0);
  });

  it("reveals selections beyond either edge by only the missing distance", () => {
    expect(commandSelectionScrollDelta(viewport, { top: 280, bottom: 320 })).toBe(20);
    expect(commandSelectionScrollDelta(viewport, { top: 80, bottom: 120 })).toBe(-20);
    expect(commandSelectionScrollDelta(viewport, { top: 400, bottom: 440 })).toBe(140);
    expect(commandSelectionScrollDelta(viewport, { top: 0, bottom: 40 })).toBe(-100);
  });

  it("aligns oversized items to their beginning without alternating between edges", () => {
    expect(commandSelectionScrollDelta(viewport, { top: 180, bottom: 500 })).toBe(80);
    expect(commandSelectionScrollDelta(viewport, { top: 100, bottom: 420 })).toBe(0);
  });
});
