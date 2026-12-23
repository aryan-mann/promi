import { expect, it } from "vitest";
import { computerImageSize } from "../src/core/system/contributions/computer-images.js";

it("reads screenshot dimensions without decoding or following malformed image segments", () => {
  const png = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  png.writeUInt32BE(13, 8); png.write("IHDR", 12, "ascii"); png.writeUInt32BE(100, 16); png.writeUInt32BE(200, 20);
  expect(computerImageSize(png, "image/png")).toEqual({ width: 100, height: 200 });
  expect(computerImageSize(png.subarray(0, 23), "image/png")).toBeUndefined();
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 100, 0, 200, 1, 1, 0x11, 0, 0xff, 0xd9]);
  expect(computerImageSize(jpeg, "image/jpeg")).toEqual({ width: 200, height: 100 });
  expect(computerImageSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), "image/jpeg")).toBeUndefined();
  expect(computerImageSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff]), "image/jpeg")).toBeUndefined();
});
