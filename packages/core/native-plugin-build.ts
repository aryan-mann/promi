import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { nativeDeclarationSchema } from "./src/core/system/plugins/source.js";

export interface NativePluginBuildEntry {
  readonly name: string;
  readonly source: string;
  readonly output: string;
}

/** Distribution-owned native entries only. No installed/profile plugins or runtime code load. */
export function nativePluginBuildEntries(requestedRoot: string): readonly NativePluginBuildEntry[] {
  if (!lstatSync(requestedRoot).isDirectory() || lstatSync(requestedRoot).isSymbolicLink()) throw new Error("Invalid bundled plugin root");
  const root = realpathSync(requestedRoot);
  const entries: NativePluginBuildEntry[] = [];
  for (const directory of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (directory.isSymbolicLink()) throw new Error("Bundled plugin entries must be directories");
    // The package's own files (package.json, README, tsconfig) and installed dependencies sit beside the plugins.
    if (directory.isFile() || (directory.isDirectory() && directory.name === "node_modules")) continue;
    if (!directory.isDirectory()) throw new Error("Bundled plugin entries must be directories");
    const plugin = join(root, directory.name);
    const manifestPath = join(plugin, "plugin.json");
    const stat = lstatSync(manifestPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) throw new Error("Invalid bundled plugin manifest");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const raw = manifest.extensions?.["com.promi"]?.native;
    if (raw === undefined) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(directory.name) || manifest.name !== directory.name) throw new Error("Bundled native plugin identity mismatch");
    const native = nativeDeclarationSchema.parse(raw);
    const source = join(plugin, native.entry);
    let current = plugin;
    for (const part of relative(plugin, source).split(sep)) {
      current = join(current, part);
      const item = lstatSync(current);
      if (item.isSymbolicLink()) throw new Error("Bundled native entry contains a symlink");
    }
    if (!lstatSync(source).isFile() || realpathSync(source) !== source || !source.startsWith(root + sep)) throw new Error("Bundled native entry is not contained");
    const output = ["built-in-plugins", directory.name, native.entry.slice(2)].join("/");
    entries.push({ name: output.slice(0, -4), source, output });
  }
  return entries;
}
