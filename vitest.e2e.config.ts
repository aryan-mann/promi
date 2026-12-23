import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: { TMPDIR: realpathSync(tmpdir()) },
    include: ["packages/core/test/**/*.e2e.test.ts"],
    environment: "node",
    fileParallelism: false,
  },
});
