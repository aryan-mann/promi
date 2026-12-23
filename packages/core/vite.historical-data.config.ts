import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { assertNativeExecutionModule } from "./native-build-graph.js";
import { auditNativeModuleClosure } from "../../scripts/native-production-closure.mjs";

// Tiny operator-only artifact; never rebuild or replace the verified application.
export default defineConfig({
  plugins: [{ name: "historical-operator-native-closure", generateBundle(_options,bundle) {
    auditNativeModuleClosure(this);
    for (const item of Object.values(bundle)) if (item.type === "chunk") for (const id of Object.keys(item.modules)) assertNativeExecutionModule(id);
  } }],
  build: {
    target: "node22", outDir: "operator-dist", emptyOutDir: false, minify: false,
    lib: { entry: fileURLToPath(new URL("./src/historical-data-operator.ts", import.meta.url)),
      formats: ["es"], fileName: () => "historical-data-operator.mjs" },
    // Bundle source-only config/protocol packages; retain the genuine already-built
    // runtime/SDK and its nominal ownership modules, resolved from core's installation.
    rollupOptions: { external: [/^node:/, /^@earendil-works\//, /^@promi\/runtime(?:\/|$)/] },
  },
});
