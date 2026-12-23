// ALL UNRUN. Separate optional test compilation; never amend the production graph.
import { cpSync } from "node:fs";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
export default defineConfig({
  plugins: [{ name: "actual-default-vault-worker-assets", closeBundle() {
    for (const name of ["crypto-worker.mjs", "age-operations.mjs"])
      cpSync(fileURLToPath(new URL(`../src/core/vault/${name}`, import.meta.url)), fileURLToPath(new URL(`../test-dist/${name}`, import.meta.url)));
  } }],
  build: {
    outDir: "test-dist", emptyOutDir: false, target: "node22", minify: false,
    lib: { entry: fileURLToPath(new URL("./native-vault-built-fixture.ts", import.meta.url)), formats: ["es"], fileName: () => "native-vault-built-fixture.mjs" },
    rollupOptions: { external: [...builtinModules, ...builtinModules.map(n => `node:${n}`), "node:sqlite", "age-encryption", /^@earendil-works\//, /^@promi\/runtime(?:\/|$)/] },
  },
});
