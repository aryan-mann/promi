import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import { z } from "zod";

import { compatibilityOnlyLayout } from "./compatibility.js";
import { PROMI_COLLECTION_FILE, STANDALONE_PLUGIN_SOURCE } from "./constants.js";
import { errorMessage, humanize, isContainedDirectory, isContainedRegularFile, isMissingPath } from "./helpers.js";
import { readAgentPlugin } from "./read.js";
import { collectionFileSchema } from "./schemas.js";
import type { DiscoverAgentPluginsOptions, DiscoveredAgentPlugin } from "./types.js";

/**
 * Find Agent Plugins in ordered roots. Each immediate child of a root (dot-folders skipped) is a
 * plugin when it has a plugin.json; otherwise it is a collection, and each of its immediate
 * children with a plugin.json is a plugin. Discovery never looks deeper. A name already found is
 * reported and skipped, so the first root wins and siblings still load.
 */
export function discoverAgentPlugins(
  roots: readonly string[],
  options: DiscoverAgentPluginsOptions = {},
): DiscoveredAgentPlugin[] {
  const onDiagnostic = options.onDiagnostic ?? (() => undefined);
  const discovered: DiscoveredAgentPlugin[] = [];
  const canonicalRoots = new Set<string>();
  const names = new Map<string, string>();

  const accept = (pluginRoot: string, source: string): void => {
    canonicalRoots.add(pluginRoot);
    const plugin = readAgentPlugin(pluginRoot, source, onDiagnostic);
    if (!plugin) return;
    const previous = names.get(plugin.definition.id);
    if (previous) {
      onDiagnostic(`Agent Plugin ${plugin.definition.id} at ${pluginRoot} is skipped: ${previous} already uses that name`);
      return;
    }
    names.set(plugin.definition.id, pluginRoot);
    discovered.push(plugin);
  };

  for (const discoveryRoot of roots) {
    for (const { candidate, directory } of childDirectories(discoveryRoot, onDiagnostic)) {
      if (canonicalRoots.has(directory)) continue;
      if (existsSync(join(directory, "plugin.json"))) {
        accept(directory, options.rootSources?.[discoveryRoot] ?? STANDALONE_PLUGIN_SOURCE);
        continue;
      }
      const compatibility = compatibilityOnlyLayout(directory);
      if (compatibility) {
        onDiagnostic(`${candidate}: ${compatibility}`);
        continue;
      }
      const source = readCollectionName(directory, onDiagnostic);
      for (const child of childDirectories(directory, onDiagnostic)) {
        if (canonicalRoots.has(child.directory)) continue;
        if (!isContainedDirectory(directory, child.directory)) {
          onDiagnostic(`${child.candidate}: a plugin in a collection must stay inside the collection; it was skipped`);
          continue;
        }
        if (existsSync(join(child.directory, "plugin.json"))) {
          accept(child.directory, source);
          continue;
        }
        const childCompatibility = compatibilityOnlyLayout(child.directory);
        if (childCompatibility) onDiagnostic(`${child.candidate}: ${childCompatibility}`);
      }
    }
  }

  return discovered;
}

/** Visible child directories of `parent`, followed to their real location, in name order. */
function childDirectories(
  parent: string,
  onDiagnostic: (message: string) => void,
): Array<{ candidate: string; directory: string }> {
  let names: string[];
  try {
    names = readdirSync(parent).filter((name) => !name.startsWith(".")).sort();
  } catch (error) {
    if (!isMissingPath(error)) onDiagnostic(`${parent}: ${errorMessage(error)}`);
    return [];
  }
  const children: Array<{ candidate: string; directory: string }> = [];
  for (const name of names) {
    const candidate = join(parent, name);
    try {
      if (!statSync(candidate).isDirectory()) continue;
      children.push({ candidate, directory: realpathSync(candidate) });
    } catch (error) {
      onDiagnostic(`${candidate}: ${errorMessage(error)}`);
    }
  }
  return children;
}

/** A collection's Settings name: `com.promi/collection.json`, or its folder name. */
function readCollectionName(collectionRoot: string, onDiagnostic: (message: string) => void): string {
  const fallback = humanize(basename(collectionRoot));
  const path = join(collectionRoot, PROMI_COLLECTION_FILE);
  if (!existsSync(path)) return fallback;
  if (!isContainedRegularFile(collectionRoot, path)) {
    onDiagnostic(`Plugin collection ${collectionRoot} ignores ${PROMI_COLLECTION_FILE}: it must be a regular file inside the collection`);
    return fallback;
  }
  try {
    return collectionFileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).displayName;
  } catch (error) {
    const reason = error instanceof z.ZodError ? z.prettifyError(error) : errorMessage(error);
    onDiagnostic(`Plugin collection ${collectionRoot} ignores invalid ${PROMI_COLLECTION_FILE}: ${reason}`);
    return fallback;
  }
}
