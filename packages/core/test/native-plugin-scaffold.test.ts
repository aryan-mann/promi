// UNRUN. Real registry/manager startup boundary, not model-turn/tool acceptance certification.
// No provider, model, session, HTTP, auth, installation or published application profile.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { createModels } from "@promi/runtime/testing";
import { context, MemoryStorage } from "@promi/runtime/native";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { scaffoldNativePlugin } from "../src/core/system/plugins/scaffold.js";

const roots: string[] = [];
function root() { const r = mkdtempSync(join(tmpdir(), "promi-native-scaffold-")); roots.push(r); return r; }
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
describe("native scaffold boundaries (UNRUN)", () => {
  it("loads the generated native extension in the real manager and mandatory-policy registry, with no dependency install", async () => {
    const r = root(), discovery = join(r, "discovery"); mkdirSync(discovery);
    const source = join(discovery, "hello-world");
    const result = scaffoldNativePlugin({ name: "hello-world" }, { directory: source, readOnlyRoots: [], assertWrite() {} });
    expect(result.activated).toBe(false);
    const manifest = JSON.parse(readFileSync(join(source, "plugin.json"), "utf8"));
    expect(manifest.extensions["com.promi"].native).toEqual({ contract: 1, entry: "./com.promi/entry.mjs" });
    expect(manifest.extensions["com.promi"].package).toBeUndefined();
    expect(readdirSync(source)).not.toContain("node_modules");
    const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(r, "profile"), PROMI_PLUGIN_DIRS: discovery } });
    for (const d of requiredDirectories(paths)) mkdirSync(d, { recursive: true });
    const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
    let manager: NativePluginManager | undefined;
    const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [],
      policy: async (call, _conversation, ctx, _phase, id) => {
        if (!manager) return { kind: "deny", revision: "startup" };
        const authority = await manager.toolAuthority(call, id, ctx);
        return { kind: authority.allowed ? "allow" : "deny", revision: authority.revision };
      } });
    const { registry, secure } = runtime.pluginBindings();
    let startup = true;
    manager = new NativePluginManager(paths, config, { registry, secure, consent: () => true,
      // Startup only: no task/conversation has been created. Not a production drain implementation.
      withIdleRebind: async publish => { if (!startup) throw new Error("Test cannot replace an active registry"); await publish(); } });
    registry.install(manager.authorityExtension()); manager.bindHarness(runtime.engine);
    try {
      await manager.reloadPlugins();
      expect(manager.problem("hello-world")).toBeUndefined();
      expect(manager.isEnabled("hello-world")).toBe(true);
      expect(registry.snapshot().extension("plugin.hello-world")).toBeDefined();
      expect(registry.snapshot().extension("promi.plugin-authority")).toBeDefined();
      expect(registry.snapshot().extension("promi.permissions")).toBeDefined();
      expect(registry.snapshot().tools().some(x => x.tool.name === "hello_world_hello")).toBe(true);
      startup = false;
    } finally { startup = true; await manager.close(); await runtime.engine.close(context.BACKGROUND_CONTEXT); config.close(); }
  });
  it("refuses read-only destinations, symlink ancestors, existing files and live write-trust revocation", () => {
    const r = root(), ro = join(r, "readonly"); mkdirSync(ro);
    expect(() => scaffoldNativePlugin({ name: "demo" }, { directory: join(ro, "demo"), readOnlyRoots: [ro], assertWrite() {} })).toThrow("read-only");
    const link = join(r, "link"); symlinkSync(ro, link);
    expect(() => scaffoldNativePlugin({ name: "demo" }, { directory: join(link, "demo"), readOnlyRoots: [], assertWrite() {} })).toThrow("symlink-free");
    const occupied = join(r, "occupied"); mkdirSync(occupied); writeFileSync(join(occupied, "keep"), "unchanged");
    expect(() => scaffoldNativePlugin({ name: "demo" }, { directory: occupied, readOnlyRoots: [], assertWrite() {} })).toThrow("new or empty");
    expect(readFileSync(join(occupied, "keep"), "utf8")).toBe("unchanged");
    const destination = join(r, "revoked"); let writes = 0;
    expect(() => scaffoldNativePlugin({ name: "demo" }, { directory: destination, readOnlyRoots: [], assertWrite(path) {
      if (path.endsWith("entry.mjs")) throw new Error("Live trust revoked"); writes++;
    } })).toThrow("Live trust revoked");
    expect(writes).toBeGreaterThan(1); expect(existsSync(join(destination, "plugin.json"))).toBe(true);
    expect(existsSync(join(destination, "com.promi/entry.mjs"))).toBe(false);
    // Partial scaffold is intentionally retained and never represented as activated.
  });
});
