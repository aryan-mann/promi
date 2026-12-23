import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { Harness, MemoryStorage, context, createRegistry } from "@promi/runtime/native";
import { createModels } from "@promi/runtime/models";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { claimNativeProfile, createNativeProfileDirectories } from "../src/core/prompts/profile.js";

// UNRUN isolated ownership/lifetime test. NOT application acceptance; the built-app
// native-application-shutdown workflow exercises real loaded code and future tasks.
describe("terminal native plugin disposal", () => {
  it("requires the same actual Harness and waits for its actual closure", async () => {
    const directory = mkdtempSync(join(tmpdir(), "promi-plugin-terminal-"));
    const paths = createAppPaths({ home: directory, env: { PROMI_PROFILE_HOME: join(directory, "profile") } });
    const lock = claimNativeProfile(paths); createNativeProfileDirectories(paths, requiredDirectories(paths));
    const config = new ProductConfigStore(paths), registry = createRegistry(), models = createModels();
    const harness = await Harness.open(new MemoryStorage(), { registry, models }, context.BACKGROUND_CONTEXT);
    const other = await Harness.open(new MemoryStorage(), { registry: createRegistry(), models }, context.BACKGROUND_CONTEXT);
    let publications = 0, disposed = 0;
    const manager = new NativePluginManager(paths, config, { mode: "disabled", registry, secure: tool => tool,
      withIdleRebind: async () => { publications++; throw new Error("Terminal teardown must never publish/rebind"); } });
    manager.bindHarness(harness); manager.subscribe(() => { disposed++; });
    try {
      await expect(manager.disposeAfterRuntime(other)).rejects.toThrow("bound Harness");
      let finished = false;
      const pending = manager.disposeAfterRuntime(harness).then(() => { finished = true; });
      await Promise.resolve(); await Promise.resolve();
      expect(finished).toBe(false); expect(disposed).toBe(0); expect(publications).toBe(0);
      await harness.close(context.BACKGROUND_CONTEXT); await harness.closed; await pending;
      expect(finished).toBe(true); expect(disposed).toBe(1); expect(publications).toBe(0);
    } finally {
      await harness.close(context.BACKGROUND_CONTEXT); await other.close(context.BACKGROUND_CONTEXT);
      config.close(); lock.release(); rmSync(directory, { recursive: true, force: true });
    }
  });
});
