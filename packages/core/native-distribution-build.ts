import { isBuiltin } from "node:module";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { build, type Plugin } from "vite";
import { nativePluginBuildEntries, type NativePluginBuildEntry } from "./native-plugin-build.js";
import { assertNativeExecutionModule } from "./native-build-graph.js";
import { auditNativeModuleClosure } from "../../scripts/native-production-closure.mjs";

// Explicit distribution inputs. Never enumerate a profile, installed package or account.
export function builtInPluginsRoot(core: string): string {
  // Let nativePluginBuildEntries lstat the package root before resolving it.
  return join(realpathSync(core), "../built-in-plugins");
}
export interface DistributionPlan {
  root: string;
  source: string;
  entry: NativePluginBuildEntry;
  watchPaths: string[];
}

// vite.config copies resources. Validate the entire native tree once, including
// uncompiled resources, and watch every checked path (including directories).
function watchPaths(root: string): string[] {
  const result: string[] = [];
  function visit(path: string) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error("Symlink in native distribution: " + path);
    if (!stat.isDirectory() && !stat.isFile()) throw new Error("Nonregular native distribution resource: " + path);
    result.push(path);
    if (stat.isDirectory()) for (const child of readdirSync(path).sort()) visit(join(path, child));
  }
  visit(root);
  return result;
}

// Check every declaration up front, then walk each resource tree immediately
// before its own compilation, not before awaiting the previous plugin's build.
function* reviewedPlans(core: string): Generator<DistributionPlan> {
  const pluginsRoot = builtInPluginsRoot(core);
  for (const entry of nativePluginBuildEntries(pluginsRoot)) {
    const [folder, name] = entry.output.split("/");
    if (!folder || !name) throw new Error("Invalid native output: " + entry.output);
    const source = join(pluginsRoot, name);
    yield { root: `${folder}/${name}`, source, entry, watchPaths: watchPaths(source) };
  }
}

export function nativeDistributionPlans(core: string): DistributionPlan[] {
  return [...reviewedPlans(core)];
}
export const nativeDistributionExternal = (id: string) => isBuiltin(id) || /^@promi\/runtime(?:\/|$)/u.test(id);

/** Each entry is an independent compilation: no dist-root shared chunks can escape
 * exact plugin consent. Runtime APIs alone stay external to preserve SDK brands/WeakMaps.
 * Core bootstrap retains its ordinary multi-entry shared graph. */
export function nativeDistributionBuild(core: string): Plugin {
  return { name: "contained-native-distributions", async generateBundle() {
    const owner = this;
    for (const { entry, watchPaths } of reviewedPlans(core)) {
      for (const path of watchPaths) owner.addWatchFile(path);
      const filename = entry.output.split("/").at(-1)!;
      const result = await build({ configFile: false, root: core, logLevel: "silent",
        plugins: [{ name: "audit-contained-native-entry",
          moduleParsed(info) {
            if (!info.id.startsWith("\u0000")) owner.addWatchFile(info.id);
            assertNativeExecutionModule(info.id);
            if (info.id.includes("/packages/runtime/src/") || /\/@earendil-works\/pi-durable\//u.test(info.id)) throw new Error("Native SDK was bundled instead of externalized: " + info.id);
          },
          generateBundle(_options, bundle) {
            auditNativeModuleClosure(this);
            const chunks = Object.values(bundle).filter(item => item.type === "chunk");
            if (chunks.length !== 1) this.error("Native distribution must be self-contained");
            for (const chunk of chunks) {
              if (!chunk.isEntry || !chunk.exports.includes("default")) this.error("Native entry must default-export a native extension factory: " + entry.output);
              for (const id of Object.keys(chunk.modules)) assertNativeExecutionModule(id);
              for (const id of [...chunk.imports, ...chunk.dynamicImports]) {
                if (!nativeDistributionExternal(id)) this.error("Unhashed native distribution dependency: " + id);
              }
            }
          },
        }],
        build: { write: false, emptyOutDir: false, target: "node22", minify: false, sourcemap: true,
          lib: { entry: entry.source, formats: ["es"], fileName: () => filename },
          rollupOptions: { external: nativeDistributionExternal, output: { codeSplitting: false } },
        },
      });
      const compiled = Array.isArray(result) ? (result.length === 1 ? result[0] : undefined) : result;
      if (!compiled || !("output" in compiled)) throw new Error("Expected one native distribution output");
      const directory = entry.output.slice(0, -filename.length);
      for (const item of compiled.output) {
        // Library assets (if introduced) must also stay under this consent root.
        if (item.fileName.includes("..") || item.fileName.startsWith("/")) throw new Error("Invalid native emitted path");
        owner.emitFile({ type: "asset", fileName: directory + item.fileName, source: item.type === "chunk" ? item.code : item.source });
      }
    }
  } };
}
