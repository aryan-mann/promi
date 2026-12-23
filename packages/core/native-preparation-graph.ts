import { fileURLToPath } from "node:url";
import type { Rolldown } from "vite";

// Audited source files, not basename/glob exemptions. New runtime functionality must
// not be hidden in profile-lock or transitively externalized through its one SDK leaf.
const sources = new Set([
  "./src/core/lifecycle/prepare-profile.ts", "./src/core/prompts/profile.ts", "./src/core/lifecycle/profile-lock.ts",
  "./src/core/chats/admission.ts", "./src/core/vault/envelope.ts", "./src/core/vault/errors.ts",
  "../config/src/index.ts", "../config/src/paths.ts", "../config/src/constants.ts",
].map(path => fileURLToPath(new URL(path, import.meta.url))));

const externals = new Set(["node:fs", "node:path", "node:url", "node:os", "@promi/runtime/profile-lock"]);

/** Shared chunks AND static/literal dynamic imports are checked before release.
 * Nothing in node_modules is permitted, even if named like an audited source leaf.
 */
export function assertNativePreparationGraph(bundle: Rolldown.OutputBundle, entry: string): void {
  const pending = [entry], seen = new Set<string>();
  while (pending.length) {
    const name = pending.pop();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const item = bundle[name];
    if (!item || item.type !== "chunk") {
      if (!externals.has(name)) {
        throw new Error("Unexpected native profile preparation external: " + name);
      }
      continue;
    }
    for (const id of Object.keys(item.modules)) {
      if (id.includes("/node_modules/")) throw new Error("Dependency runtime entered native profile preparation: " + id);
      if (!sources.has(id)) throw new Error("Application composition entered native profile preparation: " + id);
    }
    pending.push(...item.imports, ...item.dynamicImports);
  }
}
