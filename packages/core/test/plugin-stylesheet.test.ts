import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { discoverAgentPlugins } from "../src/core/system/plugins/manifest.js";
import { PluginLifecycle } from "../src/core/system/plugins/lifecycle.js";
import { MAX_PLUGIN_STYLESHEET_BYTES, pluginStylesheetProblem } from "../src/core/system/plugins/stylesheet.js";

const SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function themePlugin(css: string | undefined, promi: Record<string, unknown> = { stylesheet: "./com.promi/theme.css" }) {
  const root = mkdtempSync(join(tmpdir(), "promi-styles-"));
  roots.push(root);
  const plugin = join(root, "discovery", "ocean-theme");
  mkdirSync(join(plugin, "com.promi"), { recursive: true });
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ $schema: SCHEMA, name: "ocean-theme", version: "0.1.0", description: "Blue", extensions: { "com.promi": promi } }));
  if (css !== undefined) writeFileSync(join(plugin, "com.promi", "theme.css"), css);
  return { root, plugin };
}

describe("plugin stylesheets", () => {
  it("allows token overrides, data: URLs and fragments, and text that only looks like a reference", () => {
    expect(pluginStylesheetProblem(":root[data-theme] { --accent: #5aa7ff; }")).toBeUndefined();
    expect(pluginStylesheetProblem(".x { background: url(data:image/png;base64,AAAA); mask: url('#m'); }")).toBeUndefined();
    expect(pluginStylesheetProblem('.x { background: url( "data:image/svg+xml,<svg/>" ); }')).toBeUndefined();
    expect(pluginStylesheetProblem("/* url(https://example.com/a.png) @import 'x'; */ .x { color: red; }")).toBeUndefined();
    expect(pluginStylesheetProblem('.x::after { content: "url(https://example.com) \\201C @import"; }')).toBeUndefined();
  });

  it("refuses anything that could make a network request", () => {
    expect(pluginStylesheetProblem("@import url(other.css);")).toContain("@import");
    expect(pluginStylesheetProblem("@IMPORT 'other.css';")).toContain("@import");
    expect(pluginStylesheetProblem(".x { background: url(https://example.com/a.png); }")).toContain('"https://example.com/a.png" with url()');
    expect(pluginStylesheetProblem(".x { background: URL('//example.com/a.png'); }")).toContain("only data: URLs are allowed");
    expect(pluginStylesheetProblem("@font-face { font-family: x; src: url(font.woff2); }")).toContain("only data: URLs are allowed");
    expect(pluginStylesheetProblem(".x { background: image-set('a.png' 1x); }")).toContain("image-set()");
    // An escape can spell url( so that a text check misses it.
    expect(pluginStylesheetProblem(".x { background: \\75 rl(https://example.com/a.png); }")).toContain("backslash escape");
    expect(pluginStylesheetProblem(".x { color: red; /* open")).toContain("unterminated comment");
    expect(pluginStylesheetProblem(".x::after { content: \"open }")).toContain("unterminated string");
    expect(pluginStylesheetProblem(`.x{}${" ".repeat(MAX_PLUGIN_STYLESHEET_BYTES)}`)).toContain("larger than 256 KB");
  });

  it("discovers a CSS-only plugin's stylesheet and ignores invalid ones with a reason", () => {
    const css = ":root[data-theme] { --accent: #5aa7ff; }";
    const good = themePlugin(css);
    const [plugin] = discoverAgentPlugins([join(good.root, "discovery")]);
    expect(plugin?.stylesheet).toEqual({ path: join(good.plugin, "com.promi", "theme.css"), generation: expect.stringMatching(/^[a-f\d]{16}$/) });

    const cases: [ReturnType<typeof themePlugin>, string][] = [
      [themePlugin(undefined), "ignores its stylesheet: com.promi/theme.css must be a regular file inside the plugin"],
      [themePlugin("@import 'x.css';"), "ignores its stylesheet: com.promi/theme.css: it uses @import"],
      [themePlugin(css, { stylesheet: "./styles/theme.css" }), "ignores invalid com.promi.stylesheet"],
      [themePlugin(css, { stylesheet: "./com.promi/../outside.css" }), "ignores invalid com.promi.stylesheet"],
    ];
    for (const [bad, message] of cases) {
      const diagnostics: string[] = [];
      const [found] = discoverAgentPlugins([join(bad.root, "discovery")], { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) });
      expect(found?.stylesheet).toBeUndefined();
      expect(diagnostics.join("\n")).toContain(message);
    }
    const diagnostics: string[] = [];
    discoverAgentPlugins([join(themePlugin(css, { stylesheet: "./com.promi/theme.txt" }).root, "discovery")], { onDiagnostic: (d) => diagnostics.push(d) });
    expect(diagnostics.join("\n")).toContain("invalid");
  });

  it("prepares a stylesheet plugin as a flagged copy and refuses one with a network reference", async () => {
    const { root, plugin } = themePlugin(":root[data-theme] { --accent: #5aa7ff; }");
    const managedPluginsDir = join(root, "plugins");
    const lifecycle = new PluginLifecycle(
      { managedPluginsDir, agentPluginRoots: [join(managedPluginsDir, "active")] },
      { owner: () => undefined, apply: async (_id, _enabled, publishSelection) => { publishSelection(); }, problem: () => undefined },
    );
    await lifecycle.run({ action: "prepare", source: plugin });
    expect(lifecycle.inspect()[0]?.pending).toMatchObject({ version: "0.1.0", stylesheet: true });

    writeFileSync(join(plugin, "com.promi", "theme.css"), ".x { background: url(https://example.com/a.png); }");
    await expect(lifecycle.run({ action: "prepare", source: plugin })).rejects.toThrow("ignores its stylesheet");
  });
});
