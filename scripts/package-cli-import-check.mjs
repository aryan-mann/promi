// Parse and resolve application entries, never evaluate them. This process imports only
// side-effect-free launcher helpers and Vite's API (no createServer/preview/build calls).
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SourceTextModule } from "node:vm";
import { applicationAssets, helperNames } from "./package-cli-inventory.mjs";

const root = realpathSync(process.argv[2]);
const browserEntry = join(root, "apps/desktop/scripts/dev-browser.mjs");
const visited = new Set();
const resolutions = [];

function inside(path) {
  const offset = relative(root, path);
  return offset !== ".." && !offset.startsWith(`..${sep}`) && !offset.startsWith(sep);
}

function resolveImport(specifier, importer) {
  if (isBuiltin(specifier)) return undefined;
  const url = import.meta.resolve(specifier, pathToFileURL(importer).href);
  if (!url.startsWith("file:")) throw new Error(`Unsupported package import: ${specifier} from ${importer}`);
  const path = fileURLToPath(url);
  let canonical;
  try { canonical = realpathSync(path); }
  catch (error) { throw new Error(`Missing package import: ${specifier} from ${importer}`, { cause: error }); }
  if (!inside(canonical)) throw new Error(`Package import escapes bundle: ${specifier} from ${importer} -> ${canonical}`);
  if (!lstatSync(canonical).isFile()) throw new Error(`Package import is not a file: ${specifier} from ${importer}`);
  resolutions.push({ from: relative(root, importer), specifier, to: relative(root, canonical) });
  return canonical;
}

function checkModule(path) {
  if (visited.has(path)) return;
  visited.add(path);
  if (!path.endsWith(".mjs") && !path.endsWith(".js")) {
    throw new Error(`Application graph contains a non-JavaScript module: ${path}`);
  }
  const module = new SourceTextModule(readFileSync(path, "utf8"), { identifier: pathToFileURL(path).href });
  for (const specifier of module.dependencySpecifiers) {
    const target = resolveImport(specifier, path);
    // Third-party packages own their own internal graph. Resolve their ESM export here;
    // Vite's real runtime graph, including native dependencies, is additionally loaded below.
    if (target && !relative(root, target).split(sep).includes("node_modules")) checkModule(target);
  }
}
for (const asset of applicationAssets) {
  if (asset.endsWith(".mjs")) checkModule(join(root, asset));
}

const vitePath = resolveImport("vite", browserEntry);
const vite = await import(pathToFileURL(vitePath).href);
if (typeof vite.preview !== "function" || typeof vite.createServer !== "function") {
  throw new Error("Packaged Vite is missing browser launcher APIs");
}
const helpers = new Map();
for (const name of helperNames) {
  helpers.set(name, await import(pathToFileURL(join(root, `apps/desktop/scripts/${name}.mjs`)).href));
}
const configured = helpers.get("development-profile").configureDevelopmentProfile({}, { home: join(root, "scratch-home") });
if (configured.profileRoot !== join(root, "scratch-home/.promi-dev")) {
  throw new Error("Compiled development profile helper lost its configuration contract");
}
process.stdout.write(JSON.stringify({
  checkedApplicationModules: [...visited].map((path) => relative(root, path)),
  resolutions,
  vite: relative(root, vitePath),
  importedHelpers: [...helpers.keys()],
  applicationEntriesEvaluated: false,
}));
