import { builtinModules } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  build: {
    outDir: resolve(root, "dist"), emptyOutDir: true, target: "node22", minify: false, sourcemap: true,
    lib: {
      entry: Object.fromEntries(["index", "node", "models", "native", "profile-lock", "testing", "history", "plugins", "pi-coding-agent"].map((name) => [name, resolve(root, "src", name + ".ts")])),
      formats: ["es"], fileName: (_format, name) => name + ".mjs",
    },
    rollupOptions: { external: [
      ...builtinModules, ...builtinModules.map((name) => "node:" + name),
      // Node 22 can import SQLite before it appears in builtinModules.
      "node:sqlite",
      /^@earendil-works\//, /^@modelcontextprotocol\//, "zod",
    ] },
  },
});
