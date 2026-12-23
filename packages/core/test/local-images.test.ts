import { mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  MAX_LOCAL_IMAGE_BYTES,
  resolveLocalImage,
  validateSessionImages,
} from "../src/core/filesystem/local-images.js";

describe("local image resolution", () => {
  const temporaryDirectories: string[] = [];

  afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("recognizes a raster image outside the application workspace", () => {
    const directory = temporaryDirectory();
    const path = join(directory, "preview.png");
    writeFileSync(path, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    expect(resolveLocalImage(path, "/unrelated/workspace")).toEqual({
      path: realpathSync(path),
      contentType: "image/png",
      size: 8,
    });
    expect(resolveLocalImage(pathToFileURL(path).toString(), "/unrelated/workspace").path).toBe(
      realpathSync(path),
    );
  });

  it("rejects SVG and other content that only claims to be an image", () => {
    const directory = temporaryDirectory();
    const path = join(directory, "preview.png");
    writeFileSync(path, "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");

    expect(() => resolveLocalImage(path, directory)).toThrow("supported raster image");
  });

  it("accepts base64 raster content when its declared type matches", () => {
    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");

    expect(validateSessionImages([{ data, mimeType: "image/png" }])).toEqual([
      { type: "image", data, mimeType: "image/png" },
    ]);
  });

  it("rejects uploaded content whose declared type does not match its bytes", () => {
    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");

    expect(() => validateSessionImages([{ data, mimeType: "image/jpeg" }])).toThrow(
      "does not match",
    );
  });

  it("rejects oversized images before reading their contents", () => {
    const directory = temporaryDirectory();
    const path = join(directory, "large.png");
    writeFileSync(path, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    truncateSync(path, MAX_LOCAL_IMAGE_BYTES + 1);

    expect(() => resolveLocalImage(path, directory)).toThrow("larger than 25 MB");
  });

  function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "prom-local-image-"));
    temporaryDirectories.push(directory);
    return directory;
  }
});
