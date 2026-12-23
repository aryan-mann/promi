import { describe, expect, it } from "vitest";

import { localImagePath } from "./ChatImage.js";

describe("chat image sources", () => {
  it("routes filesystem-looking sources through the local image endpoint", () => {
    expect(localImagePath("/Users/example/preview.png")).toBe("/Users/example/preview.png");
    expect(localImagePath("file:///Users/example/preview.png")).toBe(
      "file:///Users/example/preview.png",
    );
    expect(localImagePath("artifacts/preview.png")).toBe("artifacts/preview.png");
  });

  it("leaves browser-native image sources alone", () => {
    expect(localImagePath("https://example.com/preview.png")).toBeUndefined();
    expect(localImagePath("data:image/png;base64,abc")).toBeUndefined();
    expect(localImagePath("blob:https://example.com/id")).toBeUndefined();
    expect(localImagePath("//example.com/preview.png")).toBeUndefined();
  });
});
