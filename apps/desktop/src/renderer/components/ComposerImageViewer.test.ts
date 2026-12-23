import { describe, expect, it } from "vitest";

import {
  adjacentImageId,
  type ComposerImagePreview,
} from "./ComposerImageViewer.js";

const images: ComposerImagePreview[] = [
  { id: "one", name: "one.png", mimeType: "image/png", data: "one" },
  { id: "two", name: "two.png", mimeType: "image/png", data: "two" },
  { id: "three", name: "three.png", mimeType: "image/png", data: "three" },
];

describe("adjacentImageId", () => {
  it("moves through attached images and wraps at either end", () => {
    expect(adjacentImageId(images, "one", 1)).toBe("two");
    expect(adjacentImageId(images, "three", 1)).toBe("one");
    expect(adjacentImageId(images, "one", -1)).toBe("three");
  });

  it("recovers from a missing selection and handles an empty list", () => {
    expect(adjacentImageId(images, "missing", 1)).toBe("one");
    expect(adjacentImageId([], "missing", 1)).toBeUndefined();
  });
});
