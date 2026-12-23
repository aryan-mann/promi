import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "vite";
import { nativeDistributionBuild, nativeDistributionExternal, nativeDistributionPlans } from "../native-distribution-build.js";
import { assertNativeExecutionModule } from "../native-build-graph.js";
import { sourceDigest } from "../src/core/system/plugins/source.js";
import { nativeDistributionAssets } from "../../../apps/desktop/scripts/native-distribution-assets.mjs";
import coreBuildConfig from "../vite.config.js";

// UNRUN. Real emitted builds, not execution of plugins or a profile/app launch.
const core = fileURLToPath(new URL("../", import.meta.url));
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("contained reviewed distribution packaging", () => {
  it("maps actual descriptors to actual implementations, including computed-URL leaves", () => {
    const plans = nativeDistributionPlans(core);
    const entries = plans.map(plan => plan.entry);
    expect(entries.find(entry => entry.output === "built-in-plugins/pi-web-search/com.promi/tools/main.mjs")?.source).toBe(join(realpathSync(core), "../built-in-plugins/pi-web-search/com.promi/tools/main.mjs"));
    const hostLibrary = coreBuildConfig.build?.lib;
    if (!hostLibrary || typeof hostLibrary.entry !== "object" || Array.isArray(hostLibrary.entry)) throw new Error("Actual native host library entries are required");
    const hostOwners: Record<string, string> = {
      "native-bootstrap": join(realpathSync(core), "src/core/lifecycle/bootstrap.ts"),
      "native-electron": join(realpathSync(core), "src/features/desktop/electron.ts"),
    };
    for (const required of nativeDistributionAssets.filter(path => path.endsWith(".mjs"))) {
      if (required.includes("/")) expect(entries.some(entry => entry.output === required), required).toBe(true);
      else {
        const name = required.slice(0, -4);
        expect(hostLibrary.entry[name], `actual host owner for ${required}`).toBe(hostOwners[name]);
      }
    }
  });
  it("watches nested resources and rejects links outside the compiled entry path", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "native-watch-"))); roots.push(root);
    const coreRoot = join(root, "core"); mkdirSync(coreRoot);
    const plugins = join(root, "built-in-plugins");
    const plugin = join(plugins, "example");
    const tools = join(plugin, "com.promi/tools"); mkdirSync(tools, { recursive: true });
    const resources = join(plugin, "skills/example"); mkdirSync(resources, { recursive: true });
    const skill = join(resources, "SKILL.md"); writeFileSync(skill, "example");
    writeFileSync(join(tools, "main.mjs"), "throw new Error('not imported')");
    const native = { contract: 1, entry: "./com.promi/tools/main.mjs" };
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ name: "example", extensions: { "com.promi": { native } } }));
    const [plan] = nativeDistributionPlans(coreRoot);
    expect(plan?.watchPaths).toEqual(expect.arrayContaining([plugin, tools, join(tools, "main.mjs"), resources, skill]));
    symlinkSync(skill, join(plugin, "README.md"));
    expect(() => nativeDistributionPlans(coreRoot)).toThrow(/Symlink in native distribution/);
    rmSync(plugins, { recursive: true });
    symlinkSync(coreRoot, plugins);
    expect(() => nativeDistributionPlans(coreRoot)).toThrow(/Invalid bundled plugin root/);
  });
  it("only externalizes Node and the genuine shared native SDK", () => {
    for (const id of ["node:fs", "fs", "@promi/runtime", "@promi/runtime/plugins", "@promi/runtime/native", "@promi/runtime/models"]) expect(nativeDistributionExternal(id)).toBe(true);
    for (const id of ["@earendil-works/pi-coding-agent", "../outside.mjs", "zod"]) expect(nativeDistributionExternal(id)).toBe(false);
    expect(() => assertNativeExecutionModule("/node_modules/.pnpm/@earendil-works+pi-coding-agent@1.4.0/node_modules/@earendil-works/pi-coding-agent/dist/index.js")).toThrow(/Coding Agent/);
    expect(() => assertNativeExecutionModule("/repo/packages/core/src/session-runtime.ts")).toThrow(/Legacy/);
  });
  it("emits self-contained real native implementations and digests the compiled leaves", async () => {
    const result = await build({ configFile: false, root: core, logLevel: "silent", plugins: [nativeDistributionBuild(core)],
      build: { write: false, minify: false, lib: { entry: join(core, "src/features/voice-mode/local-speech/wav.ts"), formats: ["es"] },
        rollupOptions: { external: nativeDistributionExternal } },
    });
    const compiled = Array.isArray(result) ? (result.length === 1 ? result[0] : undefined) : result;
    if (!compiled || !("output" in compiled)) throw new Error("Expected one build output");
    const assets = new Map(compiled.output.filter(item => item.type === "asset").map(item => [item.fileName, item.source]));
    // Root .mjs assets belong to the actual host library checked above, not a
    // separately consented plugin compilation. Every plugin leaf still must emit.
    for (const required of nativeDistributionAssets.filter(path => path.endsWith(".mjs") && path.includes("/"))) expect(assets.has(required), required).toBe(true);
    // The nested compilation audits ALL actual module IDs and emitted imports before assets
    // can appear here. No shared core chunk is available to a plugin compilation.
    for (const [name] of assets) expect(name).not.toMatch(/^(?:assets|chunks)\//);
    const root = realpathSync(mkdtempSync(join(tmpdir(), "native-contained-build-"))); roots.push(root);
    const plugin = "built-in-plugins/pi-web-search";
    for (const [name, content] of assets) {
      if (!name.startsWith(plugin + "/")) continue;
      mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), content);
    }
    const before = sourceDigest(join(root, plugin));
    const leaf = join(root, plugin, "com.promi/tools/main.mjs");
    writeFileSync(leaf, readFileSync(leaf, "utf8") + "\n// digest-change probe\n");
    expect(sourceDigest(join(root, plugin))).not.toBe(before);
  }, 120_000);
});
