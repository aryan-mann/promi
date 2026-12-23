import { describe, expect, it } from "vitest";
import { computerPoint } from "./computer-video.js";

describe("computer source-coordinate mapping", () => {
  it("maps high-DPI source pixels through contain fit without clicking the letterbox", () => {
    const rect = { left: 10, top: 20, width: 800, height: 800 };
    const target = { width: 1600, height: 900 };
    expect(computerPoint(rect, target, 410, 420)).toEqual({ x: 800, y: 450 });
    expect(computerPoint(rect, target, 410, 21)).toBeUndefined();
    expect(computerPoint(rect, target, 810, 420)).toBeUndefined();
    expect(computerPoint({ ...rect, width: 0 }, target, 10, 20)).toBeUndefined();
  });
  it("round-trips varied source sizes and orientations", () => {
    for (const target of [{ width: 100, height: 200 }, { width: 3840, height: 2160 }, { width: 2560, height: 1440 }]) {
      const rect = { left: 123, top: 45, width: 713, height: 591 };
      const scale = Math.min(rect.width / target.width, rect.height / target.height);
      for (const ratio of [0.01, 0.25, 0.5, 0.99]) {
        const x = target.width * ratio, y = target.height * ratio;
        const point = computerPoint(rect, target, rect.left + (rect.width - target.width * scale) / 2 + x * scale,
          rect.top + (rect.height - target.height * scale) / 2 + y * scale);
        expect(point?.x).toBeCloseTo(x);
        expect(point?.y).toBeCloseTo(y);
      }
    }
  });
});
