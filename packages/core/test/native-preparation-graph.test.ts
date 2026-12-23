/** ALL UNRUN. Compiles in-memory emitted graphs; never imports/executes output,
 * starts Promi, creates a profile, spawns a worker or exercises crypto. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build, type Plugin } from "vite";
import { nativeBuildGraph } from "../native-build-graph.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const envelope = source("../src/core/vault/envelope.ts");

function compilation(addition = "", extra: Plugin[] = []) {
  const root = mkdtempSync(join(tmpdir(), "native-preparation-graph-")); roots.push(root);
  const inert = join(root, "inert.mjs"); writeFileSync(inert, "export const inert = true;\n");
  const entry: Record<string, string> = { "prepare-native-profile": source("../src/core/lifecycle/prepare-profile.ts") };
  for (const name of ["serve", "native-bootstrap", "native-main-chat", "native-electron", "human-private-stage"]) entry[name] = inert;
  const inject: Plugin = { name: "test-only-preparation-edge", transform(code, id) {
    if (id === envelope && addition) return code + "\n" + addition;
  } };
  return build({ configFile: false, logLevel: "silent", plugins: [inject, ...extra, nativeBuildGraph()],
    build: { write: false, minify: false, lib: { entry, formats: ["es"] },
      rollupOptions: { external: id => isBuiltin(id) || id.startsWith("node:") || id.startsWith("@promi/runtime/")
        || id === "@promi/protocol" || id === "age-encryption" } },
  });
}

describe("actual native preparation emitted closure", () => {
  it("admits genuine prepare -> native-profile -> native-admission -> maintained full envelope/errors", async () => {
    await expect(compilation()).resolves.toBeDefined();
  });
  // Effects keep the injected edge in emitted reachability. No tree-shaking trick.
  for (const dynamic of [false, true]) {
    for (const [name, specifier] of [
      ["actual Vault store", "./store.js"],
      ["actual codec/worker composition", "./codec.js"],
      ["actual native model composition", "../models/storage.js"],
      ["actual protocol", "@promi/protocol"],
      ["actual Zod dependency", "zod"],
      ["runtime models external", "@promi/runtime/models"],
      ["unexpected external", "unexpected-native-preparation-package"],
      ["fake builtin", "node:not-a-real-builtin"],
      ["crypto builtin", "node:crypto"],
      ["worker builtin", "node:worker_threads"],
      ["process-spawn builtin", "node:child_process"],
    ]) it(`rejects ${dynamic ? "dynamic" : "static"} ${name}`, async () => {
      const edge = dynamic ? `console.log(() => import(${JSON.stringify(specifier)}));`
        : `import * as forbidden from ${JSON.stringify(specifier)}; console.log(forbidden);`;
      const external: Plugin = { name: "test-only-unexpected-external", resolveId(id) {
        if (id === "unexpected-native-preparation-package") return { id, external: true };
      } };
      await expect(compilation(edge, [external])).rejects.toThrow(/native profile preparation/);
    });
  }

  it("cannot launder arbitrary source or a node_modules lookalike through a trusted basename", async () => {
    for (const id of [source("../src/foreign/envelope.ts"), source("../../../foreign/envelope.ts"),
      source("../node_modules/impostor/admission.ts"), source("../src/core/vault/envelope.ts") + "?runtime"]) {
      const fixture: Plugin = { name: "test-only-resolved-foreign-module", resolveId(specifier) {
        if (specifier === "graph-fixture") return id;
      }, load(request) { if (request === id) return 'console.log("retained foreign preparation module"); export const retained = process.pid;'; } };
      // A pure `export const retained = 1` is inlined and its module is removed by the
      // real compiler. Retain an actual module effect; audit emitted code, not erased literals.
      let failure: unknown;
      try { await compilation('import { retained } from "graph-fixture"; console.log(retained);', [fixture]); }
      catch (error) { failure = error; }
      expect(failure, `Expected refusal of retained source ${id}`).toBeDefined();
      expect(String(failure)).toMatch(/native profile preparation/);
    }
  });

  it("checks contaminants in shared chunks as well as entry chunks", async () => {
    const contaminant = source("../src/core/vault/store.ts");
    // Keep the actual module in a distinct shared chunk; both prepare and serve
    // retain it. This exercises emitted dependency traversal, not a source grep.
    const share: Plugin = { name: "test-only-shared-contaminant", transform(code, id) {
      if (id.endsWith("/inert.mjs")) return code + `\nimport * as store from ${JSON.stringify(contaminant)}; console.log(store);`;
    } };
    await expect(compilation('import * as store from "./store.js"; console.log(store);', [share]))
      .rejects.toThrow(/native profile preparation/);
  });
});
