import { defineConfig } from "vitest/config";

// Run from the integrator's COW candidate after applying ONLY this overlay.
// Keep @promi/runtime's genuine existing package exports/ownership; no fake aliases.
export default defineConfig({
  test: {
    include: ["packages/core/test/{historical-data-subset,live-stable-subset-plan}.test.ts", "packages/runtime/test/history-destination-cwd.test.ts"],
    environment: "node", fileParallelism: false, testTimeout: 120_000,
  },
});
