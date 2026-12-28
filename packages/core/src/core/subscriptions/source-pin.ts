import { basename, join, sep } from "node:path";
import type { NativePluginSource, NativeSettings } from "../system/plugins/contract.js";
import { nativeSourceIdentity } from "../system/plugins/source.js";
import { hash } from "../system/product-tools/state.js";

/** Only for comparing persisted watches. Never use this as a runtime source or Vault grant. */
export function subscriptionPin(source: NativePluginSource, settings: NativeSettings, bundled: boolean): string {
  return bundled ? hash([`builtin:${source.plugin}`, source.digest, settings]) : hash([source.identity, settings]);
}

/** Older watches include the physical installation root. Reconstruct only the exact
 * current or sibling supervisor slot pin, using today's verified bytes and settings.
 * Never discover, read or grant access to anything from the other installation. */
export function matchesLegacyBundlePin(saved: string, source: NativePluginSource, settings: NativeSettings): boolean {
  if (saved === hash([source.identity, settings])) return true;
  const tail = join("source", "packages", "core", "dist", "built-in-plugins", basename(source.root));
  for (const slot of ["A", "B"]) {
    const suffix = sep + join("lifecycle", "slots", slot, tail);
    if (!source.root.endsWith(suffix)) continue;
    const sibling = join(source.root.slice(0, -suffix.length), "lifecycle", "slots", slot === "A" ? "B" : "A", tail);
    return saved === hash([nativeSourceIdentity(source.plugin, sibling, source.digest), settings]);
  }
  return false;
}
