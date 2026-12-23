import { defineConfig } from "vitest/config";

/** Release-scale measurements; not part of `pnpm test`. Run: vitest --run --config vitest.perf.config.ts */
export default defineConfig({
  test: {
    include: ["packages/core/test/perf/*.perf.ts"],
    testTimeout: 600_000,
    fileParallelism: false,
  },
});
