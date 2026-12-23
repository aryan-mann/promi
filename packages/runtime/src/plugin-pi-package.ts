import { readFileSync, realpathSync } from "node:fs";
import * as nodeModule from "node:module";
import { isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { NativePluginHost } from "./plugin-contract.js";
import { createPiProviderCompat } from "./plugin-pi-compat.js";

/**
 * Folders whose own files get Promi's import mapping, with whether Pi peer packages are mapped
 * too. Node resolve hooks are process-wide, so one hook serves every plugin and checks the
 * importer's folder.
 */
const mapped = new Map<string, { count: number; pi: boolean }>();
let installed = false;

const PI_AI = "@earendil-works/pi-ai";
const PI_CODING_AGENT = "@earendil-works/pi-coding-agent";
const RUNTIME = "@promi/runtime";

function mapping(parentURL: string | undefined): { pi: boolean } | undefined {
  if (!parentURL?.startsWith("file:")) return undefined;
  let found: { pi: boolean } | undefined;
  for (const [prefix, entry] of mapped) if (parentURL.startsWith(prefix)) found = found?.pi ? found : entry;
  return found;
}

function installHook(): void {
  if (installed) return;
  const registerHooks = (nodeModule as { registerHooks?: (hooks: object) => unknown }).registerHooks;
  if (typeof registerHooks !== "function") throw new Error("This Node.js can't map plugin imports: it lacks module.registerHooks (Node 22.15 or newer)");
  // `@promi/runtime/*` resolves from this package, so plugins share Promi's exact SDK instance.
  // Pi packages import pi-ai and pi-coding-agent as peers: pi-ai resolves exactly as Promi's
  // runtime does, and pi-coding-agent points at Promi's small compatible slice. Everything else
  // (a package's own dependencies) resolves normally.
  const self = import.meta.url;
  const models = import.meta.resolve("@promi/runtime/models");
  const codingAgent = import.meta.resolve("@promi/runtime/pi-coding-agent");
  registerHooks({
    resolve(specifier: string, context: { parentURL?: string }, next: (specifier: string, context?: object) => unknown) {
      const entry = mapping(context.parentURL);
      if (entry) {
        if (specifier === RUNTIME || specifier.startsWith(RUNTIME + "/")) return next(specifier, { ...context, parentURL: self });
        if (entry.pi && (specifier === PI_AI || specifier.startsWith(PI_AI + "/"))) return next(specifier, { ...context, parentURL: models });
        if (entry.pi && specifier === PI_CODING_AGENT) return { url: codingAgent, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  installed = true;
}

/**
 * Let files under `root` import `@promi/runtime/*` (and, with `pi`, Pi's peer packages) by their
 * bare names. Returns the release; call it when the plugin unloads.
 */
export function mapNativePluginImports(root: string, options: { pi?: boolean } = {}): () => void {
  installHook();
  const canonical = realpathSync(root);
  const prefix = pathToFileURL(canonical).href + (canonical.endsWith(sep) ? "" : "/");
  const entry = mapped.get(prefix) ?? { count: 0, pi: false };
  const pi = !!options.pi;
  mapped.set(prefix, { count: entry.count + 1, pi: entry.pi || pi });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = mapped.get(prefix);
    if (!current) return;
    if (current.count > 1) mapped.set(prefix, { count: current.count - 1, pi: current.pi });
    else mapped.delete(prefix);
  };
}

interface PiPackageJson { readonly pi?: { readonly extensions?: readonly string[] }; readonly main?: string }

/** The extension entry files a Pi package declares, each contained in the package folder. */
export function piPackageEntries(packageDir: string): string[] {
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as PiPackageJson;
  const declared = manifest.pi?.extensions ?? (manifest.main ? [manifest.main] : ["index.ts"]);
  if (!Array.isArray(declared) || declared.length === 0 || declared.length > 16) throw new Error("A Pi package must declare 1 to 16 extensions in package.json pi.extensions");
  return declared.map((entry) => {
    if (typeof entry !== "string" || !entry) throw new Error("Pi package extension entries must be file paths");
    const file = realpathSync(join(packageDir, entry));
    const inside = relative(realpathSync(packageDir), file);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) throw new Error(`Pi package extension ${entry} must be inside the package`);
    return file;
  });
}

/**
 * Load an unmodified Pi coding-agent provider package (its `package.json` `pi.extensions`) into a
 * native plugin. Its `pi.registerProvider()`, `pi.unregisterProvider()` and `pi.registerCommand()`
 * calls go through `createPiProviderCompat()`; other Pi extension APIs throw when called. TypeScript
 * entries rely on Node's type stripping, so the package must not live under `node_modules`.
 *
 * Imports of `@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent` from the package's own
 * files resolve to Promi's copies; the mapping ends when the plugin is disposed.
 */
export async function loadPiProviderPackage(host: NativePluginHost, packageDir: string): Promise<void> {
  const root = realpathSync(packageDir);
  const entries = piPackageEntries(root);
  host.onDispose(mapNativePluginImports(root, { pi: true }));
  const pi = createPiProviderCompat(host);
  for (const file of entries) {
    const module = await import(pathToFileURL(file).href) as { default?: unknown };
    if (typeof module.default !== "function") throw new Error(`Pi extension ${relative(root, file)} has no default export function`);
    await (module.default as (api: unknown) => unknown)(pi.api);
  }
  pi.finish();
}
