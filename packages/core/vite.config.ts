import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { designBuildFiles } from "./src/core/transport/design-assets.js";
import { libraryGroups } from "./src/core/apps/libraries.js";
import { buildAppRuntime } from "../../apps/desktop/scripts/build-app-runtime.mjs";
import { defineConfig } from "vite";
import { nativeBuildGraph } from "./native-build-graph.js";
import { nativeDistributionBuild } from "./native-distribution-build.js";

// Sandboxed plugin pages are self-contained. Include the pinned browser assets
// and MIT notice in the reviewed distribution, not in the source tree or a CDN.
function bundleTerminalPage(output: string) {
  const path = resolve(output, "terminal-link/com.promi/terminal.html");
  const root = dirname(createRequire(import.meta.url).resolve("@xterm/xterm/package.json"));
  const read = (file: string) => readFileSync(resolve(root, file), "utf8");
  const html = readFileSync(path, "utf8"), marker = "<!-- XTERM_BUNDLE -->";
  if (html.split(marker).length !== 2) throw new Error("Terminal entry must declare exactly one xterm bundle");
  const js = read("lib/xterm.js").replace(/<\/script/gi, "<\\/script");
  const bundle = `<!-- ${read("LICENSE")} -->\n<style>${read("css/xterm.css")}</style>\n<script>${js}\n</script>`;
  writeFileSync(path, html.replace(marker, () => bundle));
}

const external = [
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
  "@anthropic-ai/sandbox-runtime",
  // Node 22's experimental SQLite module is importable but absent from builtinModules.
  "node:sqlite",
  /^@earendil-works\//,
  // This source-owned package has its own compiled build and native SDK installation.
  /^@promi\/runtime(?:\/|$)/,
  // Runtime discovery resolves the upstream Node manager beside the public config module.
  /^pi-mcp-adapter(?:\/|$)/,
  // Preserve the real MCP package runtimes (including Node CJS stdio dependencies).
  /^@modelcontextprotocol\/(?:sdk|client|core)(?:\/|$)/,
  "jiti",
  "socket.io",
  "ws",
  "age-encryption",
  "promi-typescript",
];

// Emptying `dist` on every rebuild would leave a window in which the core has been
// written but its native entry points have not. A supervised core restarted inside that
// window dies on "Extension path does not exist", so a watch rebuild overwrites in place
// and only a one-shot build cleans up.
const watching = process.argv.includes("--watch") || process.argv.includes("-w");
const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const productDocumentationSource = resolve(sourceDirectory, "product-docs");
const developmentDocumentationSource = resolve(sourceDirectory, "../../docs/development");
const promptTemplatesSource = resolve(sourceDirectory, "prompts");
const designSource = resolve(sourceDirectory, "../../apps/desktop/vendor/side-labs-design");
const builtInPluginsSource = resolve(sourceDirectory, "../built-in-plugins");


export default defineConfig({
  plugins: [
    nativeBuildGraph(),
    nativeDistributionBuild(sourceDirectory),
    {
      name: "copy-product-documentation",
      buildStart() {
        this.addWatchFile(resolve(sourceDirectory, "app-presets"));
        this.addWatchFile(resolve(sourceDirectory, "../../apps/desktop/src/app-runtime"));
        this.addWatchFile(productDocumentationSource);
        this.addWatchFile(developmentDocumentationSource);
        this.addWatchFile(promptTemplatesSource);
        this.addWatchFile(builtInPluginsSource);
        this.addWatchFile(designSource);
      },
      async closeBundle() {
        for (const name of designBuildFiles) {
          cpSync(resolve(designSource, name), resolve(sourceDirectory, "dist/design", name));
        }
        await buildAppRuntime(resolve(sourceDirectory, "dist"), libraryGroups);
        const presets = resolve(sourceDirectory, "dist/app-presets");
        rmSync(presets, { recursive: true, force: true });
        cpSync(resolve(sourceDirectory, "app-presets"), presets, { recursive: true });
        for (const name of ["crypto-worker.mjs", "age-operations.mjs"]) {
          cpSync(resolve(sourceDirectory, "src/core/vault", name), resolve(sourceDirectory, "dist", name));
        }
        const destination = resolve(sourceDirectory, "dist/product-docs");
        rmSync(destination, { recursive: true, force: true });
        cpSync(productDocumentationSource, destination, { recursive: true });
        cpSync(developmentDocumentationSource, resolve(destination, "dev"), {
          recursive: true,
        });
        const prompts = resolve(sourceDirectory, "dist/prompts");
        rmSync(prompts, { recursive: true, force: true });
        cpSync(promptTemplatesSource, prompts, { recursive: true });
        const bundledPlugins = resolve(sourceDirectory, "dist/built-in-plugins");
        // Native code is emitted as contained assets by nativeDistributionBuild.
        // Do not delete those artifacts (or briefly remove them during watch rebuilds).
        // Tools are separate compiled entries; ship only the manifest, documentation, skills and UI.
        // Only plugin folders: the package's own manifest, config and node_modules stay behind.
        for (const plugin of readdirSync(builtInPluginsSource, { withFileTypes: true })) {
          if (!plugin.isDirectory() || plugin.name === "node_modules") continue;
          cpSync(resolve(builtInPluginsSource, plugin.name), resolve(bundledPlugins, plugin.name), {
            recursive: true,
            filter: (path) => !path.endsWith("/tools") && !path.endsWith("/tests"),
          });
        }
        bundleTerminalPage(bundledPlugins);
      },
    },
  ],
  build: {
    outDir: "dist",
    emptyOutDir: !watching,
    target: "node22",
    minify: false,
    sourcemap: true,
    lib: {
      entry: {
        serve: resolve(sourceDirectory, "src/core/lifecycle/serve.ts"),
        "native-bootstrap": resolve(sourceDirectory, "src/core/lifecycle/bootstrap.ts"),
        "prepare-native-profile": resolve(sourceDirectory, "src/core/lifecycle/prepare-profile.ts"),
        "human-private-stage": resolve(sourceDirectory, "src/core/vault/human-private-stage.ts"),
        "bash-worker": resolve(sourceDirectory, "src/core/bash/worker.ts"),
        "database-restore": resolve(sourceDirectory, "src/scripts/migration/database-restore-cli.ts"),
        client: resolve(sourceDirectory, "../client/src/index.ts"),
        "native-electron": resolve(sourceDirectory, "src/features/desktop/electron.ts"),
      },
      formats: ["es"],
      fileName: (_format, name) => `${name}.mjs`,
    },
    rollupOptions: { external },
  },
});
