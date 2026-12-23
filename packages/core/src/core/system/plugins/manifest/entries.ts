import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";

import { pluginStylesheetProblem } from "../stylesheet.js";
import { MAX_CONTRIBUTION_ENTRY_BYTES } from "./constants.js";
import { isContainedRegularFile, isRecord } from "./helpers.js";

/** Canonical object-key ordering keeps hashes stable across equivalent manifest formatting. */
export function messageUiDigest(value: unknown): string {
  const canonical = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonical);
    if (isRecord(item)) return Object.fromEntries(Object.keys(item).sort().map((key) => [key, canonical(item[key])]));
    return item;
  };
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

/** Templates cannot traverse any symlink or parent segment, even one that returns inside. */
export function readMessageComponentTemplate(pluginRoot: string, entry: string): string {
  const canonicalRoot = realpathSync(pluginRoot);
  const parts = entry.slice(2).split("/");
  let path = canonicalRoot;
  for (const [index, part] of parts.entries()) {
    if (!part || part === "." || part === "..") throw new Error("template path must not traverse parent paths");
    path = join(path, part);
    const stats = lstatSync(path);
    if (stats.isSymbolicLink() || (index < parts.length - 1 ? !stats.isDirectory() : !stats.isFile())) {
      throw new Error("template must be a regular file under the canonical plugin root without symlinks");
    }
    if (index === parts.length - 1 && stats.size > 50_000) throw new Error("template is larger than 50 KB");
  }
  if (!isContainedRegularFile(canonicalRoot, path)) throw new Error("template must stay inside the plugin");
  const content = readFileSync(path);
  if (content.byteLength > 50_000) throw new Error("template is larger than 50 KB");
  return new TextDecoder("utf-8", { fatal: true }).decode(content);
}

/** Read a contribution's entry, refusing anything outside the plugin, irregular or too large. */
export function readContributionEntry(pluginRoot: string, entryPath: string): Buffer | { problem: string } {
  if (!isContainedRegularFile(pluginRoot, entryPath)) {
    return { problem: `${relative(pluginRoot, entryPath)} must be a regular file inside the plugin` };
  }
  const content = readFileSync(realpathSync(entryPath));
  if (content.byteLength > MAX_CONTRIBUTION_ENTRY_BYTES) {
    return { problem: `${relative(pluginRoot, entryPath)} is larger than 1 MB` };
  }
  return content;
}

export function contributionGeneration(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

/** Read and check a plugin stylesheet: contained, a regular file, and free of network references. */
export function readPluginStylesheet(pluginRoot: string, path: string): string | { problem: string } {
  if (!isContainedRegularFile(pluginRoot, path)) {
    return { problem: `${relative(pluginRoot, path)} must be a regular file inside the plugin` };
  }
  const css = readFileSync(realpathSync(path), "utf8");
  const problem = pluginStylesheetProblem(css);
  return problem ? { problem: `${relative(pluginRoot, path)}: ${problem}` } : css;
}
