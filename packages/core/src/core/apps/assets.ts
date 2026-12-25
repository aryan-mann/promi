import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { libraryGroups } from "./libraries.js";

// Only paths from the sealed build allowlist, never a path from a request.
const assets = new Map<string, { bytes: Buffer; compressed?: Buffer }>();
const versions = new Map<string, string>();
function version(group: string) {
  const known = versions.get(group);
  if (known) return known;
  const root = import.meta.url.endsWith(".ts") ? "../../../dist/" : "./";
  const bytes = readFileSync(new URL(`${root}app-runtime-${group}.js`, import.meta.url));
  const digest = createHash("sha256").update(bytes).digest("hex");
  assets.set(digest, { bytes });
  versions.set(group, digest);
  return digest;
}

export function appLibraryVersions(used: ReadonlySet<string>) {
  return Object.entries(libraryGroups)
    .filter(([group, ids]) => group === "base" || ids.some(id => used.has(id)))
    .map(([group]) => version(group));
}

/** Only digests issued by this core. A view is always prepared before its first GET. */
export function appLibraryBytes(digest: string, gzip: boolean) {
  const asset = assets.get(digest);
  if (!asset) return;
  if (!gzip) return asset.bytes;
  return asset.compressed ??= gzipSync(asset.bytes, { level: 3 });
}
