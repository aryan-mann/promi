import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PROMI_MODES } from "../promi-modes.js";
import { Promi, promiImageSource, promiStillImageSource } from "./Promi.js";

describe("Promi motion", () => {
  it("always renders idle with a real single-frame PNG", () => {
    expect(promiImageSource("idle")).toBe("/assets/promi/promi-idle.png");
    const html = renderToStaticMarkup(createElement(Promi, { mode: "idle", size: 48 }));
    expect(html).toContain('width="48"');
    expect(html).toContain('height="52"');
    expect(html).not.toContain(".gif");
  });
  it("provides real still assets for reduced motion in every state", () => {
    for (const mode of Object.keys(PROMI_MODES) as (keyof typeof PROMI_MODES)[]) {
      const png = readFileSync(new URL(`../public/assets/promi/promi-${mode}.png`, import.meta.url));
      expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(png.includes(Buffer.from("acTL"))).toBe(false);
      const html = renderToStaticMarkup(createElement(Promi, { mode, announce: true }));
      expect(html).toContain('media="(prefers-reduced-motion: reduce)"');
      expect(html).toContain(`srcSet="${promiStillImageSource(mode)}"`);
      if (mode !== "idle") expect(html).toContain(`src="${promiImageSource(mode)}"`);
    }
  });
});
