import { isAbsolute, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { nativeProductionGraph } from "../../../scripts/native-production-closure.mjs";

const root = resolve(import.meta.dirname, "../src/app-runtime");
// Resolve ESM imports and transitive CJS require("react") alike. Marking
// React external in an IIFE leaves a raw require in some chart dependencies.
const shared = new Map([["react", "React"], ["react-dom", "dom"], ["react/jsx-runtime", "jsx"]]);

// A virtual entry lets a feature and its public packages share one module
// instance. React and its renderer always come from the base document.
function feature(name, ids) {
  const entry = resolve(root, `entry-${name}.js`);
  const imports = ids.map((id, i) => {
    const from = id.startsWith("@promi/ui/") ? `./${id.slice("@promi/ui/".length)}.tsx` : id;
    return `import * as m${i} from ${JSON.stringify(from)};`;
  });
  const exports = ids.map((id, i) => `${JSON.stringify(id)}:m${i}`);
  const source = `${imports.join("\n")}\nwindow.__promiApp.install({${exports.join(",")}});`;
  return { entry, plugin: {
    name: "runtime-feature", enforce: "pre",
    resolveId(id) {
      if (id === entry) return id;
      if (shared.has(id)) return `\0promi-shared-${shared.get(id)}.cjs`;
    },
    load(id) {
      if (id === entry) return source;
      for (const key of shared.values()) if (id === `\0promi-shared-${key}.cjs`) return `module.exports = window.__promiApp.${key};`;
    },
  } };
}

async function bundle(outDir, name, ids) {
  const extra = name === "base" ? undefined : feature(name, ids);
  const filename = `app-runtime-${name}.js`;
  await build({
    root, configFile: false, envDir: false, publicDir: false, logLevel: "warn",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [extra?.plugin, react(), ...(!extra ? [tailwindcss()] : []), nativeProductionGraph(), {
      name: "single-inline-app-runtime", enforce: "post",
      generateBundle(_, bundle) {
        const entry = bundle[filename];
        if (Object.keys(bundle).length !== 1 || entry?.type !== "chunk" || entry.imports.length ||
            entry.dynamicImports.length || /<\/script|\brequire\s*\(/iu.test(entry.code)) {
          throw new Error(`App runtime ${name} must be a single inline-safe script with no external assets`);
        }
      },
    }],
    build: {
      outDir, emptyOutDir: false, target: "es2022", modulePreload: false,
      lib: { entry: extra?.entry ?? resolve(root, "index.tsx"), name: "PromiAppRuntime", formats: ["iife"], fileName: () => filename },
      rolldownOptions: { output: { codeSplitting: false } },
    },
  });
}

/** Authored apps never enter this graph. Build in bounded pairs to limit peak memory. */
export async function buildAppRuntime(outDir, groups) {
  if (!isAbsolute(outDir)) throw new Error("Expected an absolute app runtime output directory");
  const entries = Object.entries(groups);
  for (let i = 0; i < entries.length; i += 2) {
    await Promise.all(entries.slice(i, i + 2).map(([name, ids]) => bundle(outDir, name, ids)));
  }
}
