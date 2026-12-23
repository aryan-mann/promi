import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PLUGIN_STYLES_OFF_KEY, pluginStylesOff } from "./plugin-styles.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe("plugin styles recovery switch", () => {
  it("is on by default and follows the stored switch", () => {
    expect(pluginStylesOff("", memoryStorage())).toBe(false);
    expect(pluginStylesOff("", memoryStorage({ [PLUGIN_STYLES_OFF_KEY]: "1" }))).toBe(true);
    expect(pluginStylesOff("", undefined)).toBe(false);
  });

  it("turns styles off from the address and keeps them off", () => {
    const storage = memoryStorage();
    expect(pluginStylesOff("?noPluginStyles=1", storage)).toBe(true);
    expect(storage.values.get(PLUGIN_STYLES_OFF_KEY)).toBe("1");
    expect(pluginStylesOff("", storage)).toBe(true);
    expect(pluginStylesOff("?noPluginStyles", memoryStorage())).toBe(true);
    expect(pluginStylesOff("?noPluginStyles=0", memoryStorage())).toBe(false);
    // Without storage the address still applies to this page.
    expect(pluginStylesOff("?noPluginStyles=1", undefined)).toBe(true);
  });
});

describe("plugin style guide", () => {
  // The bundled guide's token table must match the renderer's real theme values in both themes.
  const css = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");
  const block = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    return css.slice(start, css.indexOf("\n}", start));
  };
  const tokens = (text: string) => new Map([...text.matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gmu)].map((match) => [match[1]!, match[2]!.trim()]));
  const dark = tokens(block(":root"));
  const light = new Map([...dark, ...tokens(block(':root[data-theme="light"]'))]);
  const guide = readFileSync(join(import.meta.dirname, "../../../../packages/core/product-docs/plugins/styles.md"), "utf8");
  const rows = [...guide.matchAll(/^\| (`--[^|]+) \| [^|]+ \| ([^|]*) \| ([^|]*) \|$/gmu)];

  it("documents tokens that exist, with their dark and light values", () => {
    expect(rows.length).toBeGreaterThan(15);
    for (const [, names, darkText, lightText] of rows) {
      const listed = [...names!.matchAll(/`(--[a-z0-9-]+)`/gu)].map((match) => match[1]!);
      const darkValues = [...darkText!.matchAll(/`([^`]+)`/gu)].map((match) => match[1]!);
      const lightValues = [...lightText!.matchAll(/`([^`]+)`/gu)].map((match) => match[1]!);
      for (const [index, name] of listed.entries()) {
        expect(dark.has(name), `${name} exists`).toBe(true);
        if (darkValues[index] !== undefined) expect(dark.get(name), `${name} dark`).toBe(darkValues[index]);
        if (lightValues[index] !== undefined) expect(light.get(name), `${name} light`).toBe(lightValues[index]);
      }
    }
  });

  it("uses the selectors the renderer sets the themes with", () => {
    expect(css).toContain(':root[data-theme="light"] {');
    expect(guide).toContain(":root[data-theme] {");
    expect(guide).toContain(':root[data-theme="dark"] {');
  });
});
