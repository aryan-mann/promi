import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { builtinModules } from "node:module";
import { resolve } from "node:path";
import { serveDesignAsset } from "../../packages/core/src/core/transport/design-assets.js";
import { nativeProductionGraph } from "../../scripts/native-production-closure.mjs";

/**
 * Modules that must stay external in the Node-side bundles.
 *
 * `electron` is critical: the npm package of that name is only an installer shim that locates the
 * binary, so bundling it makes the app import that shim instead of Electron's built-in module and
 * fail at startup with a misleading "failed to install correctly" error.
 */
const nodeExternals = [
  "electron",
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
];

/**
 * Build configuration for the three Electron-only targets.
 *
 * The Pi runtime is built independently by `@promi/core`; keeping it out of
 * this config is what lets the same service run under plain Node on a VM.
 */
export default defineConfig({
  main: {
    plugins: [nativeProductionGraph()],
    build: {
      minify: true,
      externalizeDeps: false,
      outDir: "out/main",
      rollupOptions: {
        input: { index: resolve(__dirname, "src/main/index.ts") },
        // The workspace packages are TypeScript sources with no build step, so they are bundled
        // rather than externalized; Node could not load them from node_modules at runtime.
        external: nodeExternals,
      },
    },
  },
  preload: {
    plugins: [nativeProductionGraph()],
    build: {
      minify: true,
      externalizeDeps: false,
      outDir: "out/preload",
      rollupOptions: {
        input: { index: resolve(__dirname, "src/preload/index.ts") },
        // A sandboxed preload script cannot require modules at runtime, so everything except
        // Electron itself has to be inside its bundle.
        external: nodeExternals,
        output: { format: "cjs" },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    plugins: [react(), tailwindcss(), nativeProductionGraph(), {
      name: "design-assets-electron-dev",
      configureServer(server) {
        // Electron's Vite server has no core proxy. Serve the same closed set on
        // its own origin, without transforming modules or injecting HMR scripts.
        const prefix = "/app/design-assets/dev/";
        const root = new URL("./vendor/side-labs-design/", import.meta.url);
        server.middlewares.use((request, response, next) => {
          if (request.method !== "GET" || !request.url?.startsWith(prefix)) return next();
          void serveDesignAsset(request.url.slice(prefix.length), response, root);
        });
      },
    }],
    resolve: {
      alias: {
        "@": resolve(__dirname, "src/renderer"),
      },
    },
    build: {
      minify: true,
      outDir: "out/renderer",
      // Fonts stay files: the page's font-src 'self' policy blocks data: fonts.
      assetsInlineLimit: (file: string) => (/\.(?:woff2?|ttf|otf|eot)$/iu.test(file) ? false : undefined),
      rollupOptions: {
        input: { index: resolve(__dirname, "src/renderer/index.html") },
      },
    },
  },
});
