import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isBuiltin } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "vite";
import { nativePluginBuildEntries } from "../native-plugin-build.js";
import { nativeBuildGraph } from "../native-build-graph.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-plugin-build-"))); roots.push(root);
  const plugins = join(root, "plugins"); mkdirSync(plugins);
  const add = (name: string, native: unknown = { contract: 1, entry: "./com.promi/tools/main.mjs" }) => {
    const directory = join(plugins, name); mkdirSync(join(directory, "com.promi/tools"), { recursive: true });
    writeFileSync(join(directory, "plugin.json"), JSON.stringify({ name, extensions: { "com.promi": native === undefined ? {} : { native } } }));
    // Discovery must not execute this file.
    writeFileSync(join(directory, "com.promi/tools/main.mjs"), "throw new Error('Inventory must not import plugin code');\n");
    return directory;
  };
  return { root, plugins, add };
}

describe("distribution native plugin build inventory", () => {
  it("collects all native entries deterministically without executing them", () => {
    const f = fixture(); f.add("zeta"); f.add("alpha");
    const entries = nativePluginBuildEntries(f.plugins);
    expect(entries.map(e => e.name)).toEqual(["built-in-plugins/alpha/com.promi/tools/main", "built-in-plugins/zeta/com.promi/tools/main"]);
    expect(entries.map(e => e.output)).toEqual(entries.map(e => `${e.name}.mjs`));
    expect(entries[0]?.source).toBe(join(f.plugins, "alpha/com.promi/tools/main.mjs"));
  });
  it("does not invent native build entries for resource-only or legacy manifests", () => {
    const f = fixture(); const directory = f.add("resources");
    writeFileSync(join(directory, "plugin.json"), JSON.stringify({ name: "resources", extensions: { "com.promi": {} } }));
    const legacy = f.add("legacy");
    writeFileSync(join(legacy, "plugin.json"), JSON.stringify({ name: "legacy", extensions: { "com.promi": { package: "./tools" } } }));
    expect(nativePluginBuildEntries(f.plugins)).toEqual([]);
  });
  it.each([
    { contract: 2, entry: "./com.promi/tools/main.mjs" },
    { contract: 1, entry: "../escape.mjs" },
    { contract: 1, entry: "/outside.mjs" },
    { contract: 1, entry: "./com.promi/tools/../outside.mjs" },
    { contract: 1, entry: "./com.promi/tools/main.ts" },
    { contract: 1, entry: "./com.promi/tools/main.mjs", extra: true },
  ])("refuses entries the runtime native contract would reject: %j", declaration => {
    const f = fixture(); f.add("invalid", declaration);
    expect(() => nativePluginBuildEntries(f.plugins)).toThrow();
  });
  it("skips the package's own files and node_modules, but not a linked plugin folder", () => {
    const f = fixture(); f.add("owned", { contract: 1, entry: "./com.promi/tools/main.mjs" });
    writeFileSync(join(f.plugins, "package.json"), "{}\n");
    mkdirSync(join(f.plugins, "node_modules/typebox"), { recursive: true });
    expect(nativePluginBuildEntries(f.plugins).map(e => e.name)).toEqual(["built-in-plugins/owned/com.promi/tools/main"]);
    symlinkSync(join(f.plugins, "owned"), join(f.plugins, "linked"));
    expect(() => nativePluginBuildEntries(f.plugins)).toThrow(/directories/);
  });
  it("refuses manifest identity changes and linked manifest/entry paths", () => {
    const f = fixture(); const directory = f.add("owned");
    writeFileSync(join(directory, "plugin.json"), JSON.stringify({ name: "other", extensions: { "com.promi": { native: { contract: 1, entry: "./com.promi/tools/main.mjs" } } } }));
    expect(() => nativePluginBuildEntries(f.plugins)).toThrow(/identity/);
    writeFileSync(join(directory, "plugin.json"), JSON.stringify({ name: "owned", extensions: { "com.promi": { native: { contract: 1, entry: "./com.promi/tools/main.mjs" } } } }));
    rmSync(join(directory, "com.promi/tools/main.mjs"));
    const outside = join(f.root, "outside.mjs"); writeFileSync(outside, "export default {};\n");
    symlinkSync(outside, join(directory, "com.promi/tools/main.mjs"));
    expect(() => nativePluginBuildEntries(f.plugins)).toThrow(/symlink/);
  });
});

// Tests the actual emitted Vite/Rollup graph, not source-string matching or code execution.
describe("native distribution graph guard", () => {
  it.each([false, true])("checks optional native plugin imports (Coding Agent=%s)", async forbidden => {
    const f = fixture(); const inputs: Record<string, string> = {};
    for (const name of ["serve", "native-bootstrap", "native-main-chat", "native-electron", "human-private-stage"]) {
      const path = join(f.root, `${name}.mjs`); writeFileSync(path, `export const entry = ${JSON.stringify(name)};\n`); inputs[name] = path;
    }
    inputs["prepare-native-profile"] = fileURLToPath(new URL("../src/core/lifecycle/prepare-profile.ts", import.meta.url));
    const plugin = join(f.root, "plugin.mjs");
    writeFileSync(plugin, forbidden ? "export { createAgentSession } from '@earendil-works/pi-coding-agent';\n" : "export const nativePlugin = true;\n");
    inputs["built-in-plugins/example/com.promi/tools/main"] = plugin;
    const result = build({ configFile: false, logLevel: "silent", plugins: [nativeBuildGraph()],
      build: { write: false, minify: false, lib: { entry: inputs, formats: ["es"] }, rollupOptions: { external: id => isBuiltin(id) || id === "@promi/runtime/profile-lock" || id === "@earendil-works/pi-coding-agent" } } });
    if (forbidden) await expect(result).rejects.toThrow(/Coding Agent/);
    else await expect(result).resolves.toBeDefined();
  });
});
