import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/** Pin tested SDK and transport cohorts independently; never revive the retired Pi transport. */
export const PI_VERSION = "1.4.0";
export const CHORD_VERSION = "1.4.0";
const retired = new Set(["@earendil-works/pi-client", "@earendil-works/pi-protocol", "@earendil-works/pi-server"]);
export const RUNTIME_VERSION = "1.5.2";
const runtimeManifest = "packages/runtime/package.json";
const sections = ["dependencies", "devDependencies", "optionalDependencies"];
const isPiPackage = (name) => name === "@earendil-works/chord" || name.startsWith("@earendil-works/pi-");

export function validatePiVersionPolicy(entries) {
  let declarations = 0;
  const errors = [];
  for (const { path, manifest } of entries) {
    for (const section of sections) {
      for (const [name, version] of Object.entries(manifest[section] ?? {})) {
        if (!isPiPackage(name)) continue;
        declarations += 1;
        if (retired.has(name)) {
          errors.push(`${path}: ${section}.${name} is retired; use the product Chord transport`);
          continue;
        }
        const expected = path === runtimeManifest ? RUNTIME_VERSION : name === "@earendil-works/chord" ? CHORD_VERSION : PI_VERSION;
        if (version !== expected) errors.push(`${path}: ${section}.${name} is ${version}; expected exact ${expected}`);
      }
    }
  }
  if (declarations === 0) errors.push("No Pi/Chord declarations were found");
  if (errors.length) throw new Error(`Pi/Chord version policy failed:\n${errors.join("\n")}`);
  return { version: PI_VERSION, declarations };
}

export async function checkPiVersionPolicy(root = new URL("../", import.meta.url)) {
  const manifests = ["package.json"];
  for (const parent of ["apps", "packages"]) {
    for (const entry of await readdir(new URL(`${parent}/`, root), { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && (await readdir(new URL(`${parent}/${entry.name}/`, root))).includes("package.json")) {
        manifests.push(`${parent}/${entry.name}/package.json`);
      }
    }
  }
  if (!manifests.includes(runtimeManifest)) throw new Error("Missing runtime manifest");
  const entries = await Promise.all(manifests.map(async (path) => ({
    path,
    manifest: JSON.parse(await readFile(new URL(path, root), "utf8")),
  })));
  return validatePiVersionPolicy(entries);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = await checkPiVersionPolicy();
    console.log(`Pi ${result.version}; Chord ${CHORD_VERSION}; runtime ${RUNTIME_VERSION}: ${result.declarations} coherent declarations`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
