import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { discoverAgentPlugins } from "../src/core/system/plugins/manifest.js";

const SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const viewerSetting = {
  schema: {
    type: "object",
    properties: {
      trajectoryViewer: { type: "boolean", title: "Trajectory viewer", description: "Open .trajectory.json files as a timeline.", default: true },
      label: { type: "string", title: "Label", description: "A label.", default: "x" },
    },
    required: [],
    additionalProperties: false,
  },
};

function plugin(promi: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "promi-plugin-config-"));
  roots.push(root);
  const pluginRoot = join(root, "discovery", "experiments");
  mkdirSync(join(pluginRoot, "com.promi", "ui"), { recursive: true });
  writeFileSync(join(pluginRoot, "com.promi", "ui", "timeline.html"), "<!doctype html><p>timeline</p>");
  writeFileSync(join(pluginRoot, "plugin.json"), JSON.stringify({ $schema: SCHEMA, name: "experiments", version: "0.3.0", description: "Experiments", extensions: { "com.promi": promi } }));
  const diagnostics: string[] = [];
  const [found] = discoverAgentPlugins([join(root, "discovery")], { onDiagnostic: (message) => diagnostics.push(message) });
  return { found, diagnostics: diagnostics.join("\n") };
}

const viewer = (extra: Record<string, unknown> = {}) => ({
  id: "timeline", kind: "fileViewer", title: "Timeline", fileSuffixes: [".trajectory.json"], entry: "./com.promi/ui/timeline.html", ...extra,
});

describe("plugin-level settings", () => {
  it("gives a plugin without code a Settings form and ties a contribution to one of its booleans", () => {
    const { found, diagnostics } = plugin({ configuration: viewerSetting, contributions: [viewer({ enabledBy: "trajectoryViewer" })] });
    expect(diagnostics).toBe("");
    expect(found?.definition.configuration?.schema.properties.trajectoryViewer).toMatchObject({ type: "boolean", default: true });
    expect(found?.definition.configuration?.target).toBeUndefined();
    expect(found?.contributions[0]).toMatchObject({ id: "timeline", enabledBy: "trajectoryViewer" });
  });

  it("ignores a contribution whose enabledBy is not a boolean setting", () => {
    for (const enabledBy of ["missing", "label"]) {
      const { found, diagnostics } = plugin({ configuration: viewerSetting, contributions: [viewer({ enabledBy })] });
      expect(found?.contributions).toEqual([]);
      expect(diagnostics).toContain(`ignores contribution timeline: enabledBy ${enabledBy} is not a boolean setting in com.promi.configuration`);
    }
    const { found, diagnostics } = plugin({ contributions: [viewer({ enabledBy: "trajectoryViewer" })] });
    expect(found?.contributions).toEqual([]);
    expect(diagnostics).toContain("enabledBy trajectoryViewer is not a boolean setting");
  });

  it("ignores an invalid form and accepts one with a target where the plugin's code reads it", () => {
    const missingDefault = structuredClone(viewerSetting);
    delete (missingDefault.schema.properties.trajectoryViewer as { default?: boolean }).default;
    const invalid = plugin({ configuration: missingDefault });
    expect(invalid.diagnostics).toContain("ignores invalid com.promi.configuration:");
    expect(invalid.found?.definition.configuration).toBeUndefined();
    const targeted = { ...viewerSetting, target: { type: "custom-json", path: "extensions/experiments/config.json" } };
    const { found, diagnostics } = plugin({ configuration: targeted });
    expect(diagnostics).toBe("");
    expect(found?.definition.configuration?.target).toEqual({ type: "custom-json", path: "extensions/experiments/config.json" });
  });
});
