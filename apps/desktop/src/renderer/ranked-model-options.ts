import type { ModelSelectorPair, ThinkingLevel } from "@promi/protocol";
import type { ModelOption } from "./model-options.js";

export function sameModelPair(a: ModelSelectorPair, b: ModelSelectorPair): boolean {
  return a.model === b.model && a.thinking === b.thinking;
}

export function rankedPairStatus(pair: ModelSelectorPair, models: readonly ModelOption[]): {
  model: ModelOption | undefined;
  issue: string | undefined;
} {
  const model = models.find((model) => `${model.provider}/${model.id}` === pair.model);
  return {
    model,
    issue: !model ? "Model removed or disabled"
      : !model.authenticated ? "Provider unavailable — connect in Models"
      : !model.supportedThinkingLevels.includes(pair.thinking) ? "Effort no longer supported"
      : undefined,
  };
}

/** Preserve every rank (including stale entries) so unavailable stops never change the scale. */
export function pairAtSliderStop(pairs: readonly ModelSelectorPair[], stop: number): ModelSelectorPair | undefined {
  return Number.isInteger(stop) && stop >= 0 && stop < pairs.length ? pairs[pairs.length - 1 - stop] : undefined;
}

export function sliderStopForPair(pairs: readonly ModelSelectorPair[], model: string | undefined, thinking: ThinkingLevel): number | undefined {
  const rank = pairs.findIndex((pair) => pair.model === model && pair.thinking === thinking);
  return rank < 0 ? undefined : pairs.length - 1 - rank;
}

export function moveRankedPair(pairs: readonly ModelSelectorPair[], from: number, to: number): ModelSelectorPair[] {
  const next = [...pairs];
  if (from < 0 || from >= pairs.length || to < 0 || to >= pairs.length) return next;
  const [pair] = next.splice(from, 1);
  if (pair) next.splice(to, 0, pair);
  return next;
}

/** Insertion slots are before the first row, between rows, or after the final row. */
export function rankedDropSlot(rowCenters: readonly number[], pointerY: number): number {
  const next = rowCenters.findIndex(center => pointerY < center);
  return next === -1 ? rowCenters.length : next;
}

export function rankAfterDrop(from: number, slot: number): number {
  return slot > from ? slot - 1 : slot;
}
