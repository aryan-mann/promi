import { resolve } from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { nativeProductionGraph } from "../../../scripts/native-production-closure.mjs";

const desktopDir = resolve(import.meta.dirname, "..");
const rendererRoot = resolve(desktopDir, "src/renderer");

await build({
  configFile: false,
  // Relative chunk/preload URLs preserve the host's generation-qualified asset base.
  base: "./",
  root: rendererRoot,
  plugins: [react(), tailwindcss(), tailscaleBrowserCspPlugin(), nativeProductionGraph()],
  resolve: {
    alias: {
      "@": rendererRoot,
    },
  },
  build: {
    outDir: resolve(desktopDir, "out/renderer"),
    emptyOutDir: true,
      // Fonts stay files: the page's font-src 'self' policy blocks data: fonts.
      assetsInlineLimit: (file) => (/\.(?:woff2?|ttf|otf|eot)$/iu.test(file) ? false : undefined),
    rollupOptions: {
      input: { index: resolve(rendererRoot, "index.html") },
    },
  },
});

function tailscaleBrowserCspPlugin() {
  const policy = [
    "default-src 'none'",
    "script-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "frame-src 'self'",
    "object-src blob:",
    "connect-src 'self' http: https: ws: wss:",
  ].join("; ");
  return {
    name: "promi-tailscale-browser-csp",
    transformIndexHtml(html) {
      return html.replace(
        /content="default-src 'none';[^"]+"/,
        `content="${policy}"`,
      );
    },
  };
}
