import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "../src/renderer");
await build({
  root,
  configFile: false,
  publicDir: false,
  base: "/",
  plugins: [react(), tailwind()],
  resolve: { alias: { "@": root } },
  build: {
    rollupOptions: { input: resolve(root, "labpreview/index.html") },
    outDir: resolve(root, "../../out/preview"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
});
const { rename } = await import("node:fs/promises");
await rename(
  resolve(root, "../../out/preview/labpreview/index.html"),
  resolve(root, "../../out/preview/index.html"),
);
