import { canvasTableKind, type CanvasTableKind } from "@promi/protocol";

// Kept apart from the parser so recognising a table file does not load it.

export type DelimitedKind = CanvasTableKind;

/** Core uses the same rule to give table files their larger size limits. */
export const delimitedKind = canvasTableKind;
