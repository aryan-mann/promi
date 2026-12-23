import { describe, expect, it } from "vitest";
import type { ModelSelectorPair } from "@promi/protocol";
import type { ModelOption } from "./model-options.js";
import { moveRankedPair, pairAtSliderStop, rankAfterDrop, rankedDropSlot, rankedPairStatus, sliderStopForPair } from "./ranked-model-options.js";

const pairs: ModelSelectorPair[] = [
  { model: "test/reasoner", thinking: "high" },
  { model: "test/reasoner", thinking: "low" },
  { model: "test/plain", thinking: "off" },
];
const models: ModelOption[] = [
  { provider: "test", id: "reasoner", name: "Reasoner", authenticated: true, supportedThinkingLevels: ["off", "low", "high"] },
  { provider: "test", id: "plain", name: "Plain", authenticated: true, supportedThinkingLevels: ["off"] },
];

describe("user-ranked model pairs", () => {
  it("maps first rank to full/right and preserves distinct efforts for one model", () => {
    expect(pairAtSliderStop(pairs, 0)).toEqual(pairs[2]);
    expect(pairAtSliderStop(pairs, 2)).toEqual(pairs[0]);
    expect(sliderStopForPair(pairs, "test/reasoner", "low")).toBe(1);
    expect(sliderStopForPair(pairs, "test/reasoner", "high")).toBe(2);
    expect(sliderStopForPair(pairs, "test/reasoner", "medium")).toBeUndefined();
    expect(pairAtSliderStop(pairs, 0.5)).toBeUndefined();
    expect(pairAtSliderStop([], 0)).toBeUndefined();
    expect(pairAtSliderStop([pairs[0]!], 0)).toEqual(pairs[0]);
  });
  it("keeps stale stops in place and distinguishes unavailable models from unsupported effort", () => {
    expect(rankedPairStatus(pairs[0]!, models).issue).toBeUndefined();
    expect(rankedPairStatus(pairs[0]!, []).issue).toMatch(/removed or disabled/);
    expect(rankedPairStatus(pairs[0]!, [{ ...models[0]!, authenticated: false }]).issue).toMatch(/unavailable/);
    expect(rankedPairStatus({ model: "test/plain", thinking: "high" }, models).issue).toMatch(/no longer supported/);
    expect(rankedPairStatus(pairs[2]!, models).issue).toBeUndefined();
    expect(sliderStopForPair(pairs, "test/plain", "off")).toBe(0);
  });
  it("reorders immutably for drag and keyboard buttons without changing pairs", () => {
    const moved = moveRankedPair(pairs, 0, 2);
    expect(moved).toEqual([pairs[1], pairs[2], pairs[0]]);
    expect(moveRankedPair(moved, 2, 0)).toEqual(pairs);
    expect(moveRankedPair(pairs, -1, 1)).toEqual(pairs);
    expect(pairs[0]?.thinking).toBe("high");
  });

  it("inserts above or below each row’s midpoint without swapping or off-by-one moves", () => {
    const centers = [20, 60, 120];
    const moveAt = (from: number, y: number) => moveRankedPair(pairs, from, rankAfterDrop(from, rankedDropSlot(centers, y)));
    expect(moveAt(0, 51)).toEqual(pairs); // above row 2 is the original position
    expect(moveAt(0, 69)).toEqual([pairs[1], pairs[0], pairs[2]]);
    expect(moveAt(0, 128)).toEqual([pairs[1], pairs[2], pairs[0]]);
    expect(moveAt(2, 69)).toEqual(pairs); // below row 2 is also the original position
    expect(moveAt(2, 51)).toEqual([pairs[0], pairs[2], pairs[1]]);
    const strongestFirst = moveAt(2, 10);
    expect(strongestFirst).toEqual([pairs[2], pairs[0], pairs[1]]);
    expect(pairAtSliderStop(strongestFirst, 2)).toEqual(pairs[2]);
  });
});
