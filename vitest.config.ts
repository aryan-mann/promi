import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/desktop/src/renderer", import.meta.url)),
    },
  },
  test: {
    // Native profiles require canonical ancestors, including the macOS temp directory.
    env: { TMPDIR: realpathSync(tmpdir()) },
    include: ["packages/*/{src,test}/**/*.test.ts", "apps/desktop/src/**/*.test.ts"],
    exclude: ["**/*.e2e.test.ts"],
    environment: "node",
    tags: [{ name: "stress", description: "Endurance and capacity boundaries (included in the full gate)" }],
  },
});
