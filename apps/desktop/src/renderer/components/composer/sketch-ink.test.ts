import { describe, expect, it } from "vitest";

import { inkBounds } from "./sketch-ink.js";

function canvasWithInk(width: number, height: number, inked: readonly [number, number][]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y] of inked) data[(y * width + x) * 4 + 3] = 255;
  return { width, height, getContext: () => ({ getImageData: () => ({ data }) as ImageData }) };
}

describe("inkBounds", () => {
  it("crops to the drawn pixels plus the margin", () => {
    expect(inkBounds(canvasWithInk(100, 80, [[30, 20], [60, 50]]), 5)).toEqual({ x: 25, y: 15, width: 41, height: 41 });
  });

  it("keeps the margin inside the canvas", () => {
    expect(inkBounds(canvasWithInk(10, 10, [[0, 0], [9, 9]]), 4)).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });

  it("has nothing to save on a blank canvas", () => {
    expect(inkBounds(canvasWithInk(10, 10, []), 4)).toBeUndefined();
  });
});
