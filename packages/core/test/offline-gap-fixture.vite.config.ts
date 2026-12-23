// UNRUN. Optional TEST-ONLY compilation, separate from normal production build.
// From packages/core: pnpm exec vite build --config test/offline-gap-fixture.vite.config.ts
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
export default defineConfig({
  build: {
    outDir: "test-dist", emptyOutDir: false, target: "node22", minify: false,
    lib: { entry: fileURLToPath(new URL("./offline-gap-fixture.ts", import.meta.url)), formats: ["es"], fileName: () => "offline-gap-fixture.mjs" },
    rollupOptions: { external: [...builtinModules, ...builtinModules.map(n => `node:${n}`), "node:sqlite", /^@earendil-works\//, /^@promi\/runtime(?:\/|$)/] },
  },
});
