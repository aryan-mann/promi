import type { Plugin } from "vite";
import { assertNativePreparationGraph } from "./native-preparation-graph.js";
import { auditNativeModuleClosure } from "../../scripts/native-production-closure.mjs";

/** Shared by the core graph and isolated native distribution compilations. */
export function assertNativeExecutionModule(id: string): void {
  if (/^@earendil-works\/pi-coding-agent(?:\/|$)/u.test(id) || /(?:\/|@)earendil-works[+/]pi-coding-agent(?:@|\/)/u.test(id) || id.includes("/@earendil-works/pi-coding-agent/")) throw new Error("Coding Agent entered a native execution graph: " + id);
  if (/\/packages\/core\/src\/(?:serve|service|plugins|model-settings|skills|session-runtime)\.ts$/u.test(id)) throw new Error("Legacy orchestration entered a native execution graph: " + id);
}

/** Validate emitted native reachability, not source spelling. Historical CAG source is
 * development/reader-only and is not a production output contract. */
export function nativeBuildGraph(): Plugin {
  return { name: "native-default-execution-graph", generateBundle(_options, bundle) {
    const roots = Object.values(bundle).filter(item => item.type === "chunk" && item.isEntry && ["serve", "native-bootstrap"].includes(item.name));
    if (roots.length !== 2) this.error("Native default/bootstrap entries are required");
    for (const feature of ["native-electron", "human-private-stage"]) {
      const entry = Object.values(bundle).find(item => item.type === "chunk" && item.isEntry && item.name === feature);
      if (!entry || entry.type !== "chunk") this.error("Required native feature entry missing: " + feature);
      roots.push(entry);
    }
    const preparation = Object.values(bundle).find(item => item.type === "chunk" && item.isEntry && item.name === "prepare-native-profile");
    if (!preparation) this.error("Native profile preparation entry is required");
    assertNativePreparationGraph(bundle, preparation.fileName);
    const nativePlugins = Object.values(bundle).filter(item => item.type === "chunk" && item.isEntry && item.name.startsWith("built-in-plugins/"));
    auditNativeModuleClosure(this);
    const pending = [...roots, ...nativePlugins].map(root => root.fileName), seen = new Set<string>();
    while (pending.length) {
      const name = pending.pop(); if (!name || seen.has(name)) continue; seen.add(name);
      assertNativeExecutionModule(name);
      const item = bundle[name]; if (!item || item.type !== "chunk") continue;
      for (const id of Object.keys(item.modules)) {
        assertNativeExecutionModule(id);
      }
      pending.push(...item.imports, ...item.dynamicImports);
    }
  } };
}
