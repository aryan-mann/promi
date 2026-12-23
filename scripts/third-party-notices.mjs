import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const noticeDirectory = "THIRD_PARTY_NOTICES";
export const noticeAssets = [`${noticeDirectory}/README.md`, `${noticeDirectory}/manifest.json`, `${noticeDirectory}/SPEECH.md`];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function readAsset(root, path) {
  if (typeof path !== "string" || path.includes("\\") || isAbsolute(path)
    || path.split("/").some((part) => part === ".." || part === "")) {
    throw new Error(`Invalid legal asset path: ${String(path)}`);
  }
  let canonical;
  try { canonical = realpathSync(join(root, path)); }
  catch (cause) { throw new Error(`Missing required legal asset: ${path}`, { cause }); }
  const offset = relative(realpathSync(root), canonical);
  if (offset === ".." || offset.startsWith(`..${sep}`) || isAbsolute(offset)) {
    throw new Error(`Legal asset escapes its root: ${path}`);
  }
  if (!lstatSync(canonical).isFile() || lstatSync(canonical).size === 0) {
    throw new Error(`Legal asset must be a nonempty file: ${path}`);
  }
  return readFileSync(canonical);
}

/** Offline integrity/coverage gate, not a determination of redistribution rights. */
export function verifyNotices(root, { integrityOnly = false, source = false } = {}) {
  for (const asset of noticeAssets) readAsset(root, asset);
  const manifest = JSON.parse(readAsset(root, noticeAssets[1]).toString("utf8"));
  if (manifest.schema !== 1 || !Array.isArray(manifest.components) || !manifest.components.length) {
    throw new Error("Invalid third-party notice manifest");
  }
  const assets = new Set(noticeAssets);
  const unresolved = [];
  const identities = new Set();
  for (const component of manifest.components) {
    if (typeof component.name !== "string" || !component.name || typeof component.version !== "string"
      || !component.version || !Array.isArray(component.notices)) throw new Error("Invalid notice component");
    const id = `${component.name}@${component.version}`;
    if (identities.has(id)) throw new Error(`Duplicate notice component: ${id}`);
    identities.add(id);
    if (component.unresolved || component.notices.length === 0) unresolved.push(id);
    for (const notice of component.notices) {
      if (!/^texts\/[a-f0-9]{64}\.txt$/.test(notice.file) || !/^[a-f0-9]{64}$/.test(notice.sha256)
        || !notice.source || typeof notice.source !== "object") throw new Error(`Invalid notice reference: ${id}`);
      const asset = `${noticeDirectory}/${notice.file}`;
      if (digest(readAsset(root, asset)) !== notice.sha256) throw new Error(`Legal asset hash mismatch: ${asset}`);
      assets.add(asset);
    }
  }
  if (source) {
    if (digest(readAsset(root, "pnpm-lock.yaml")) !== manifest.lockfileSha256) {
      throw new Error("Third-party notice review is stale: pnpm-lock.yaml changed; review the dependency delta");
    }
    if (!Array.isArray(manifest.patches)) throw new Error("Missing patch provenance");
    for (const patch of manifest.patches) {
      if (digest(readAsset(root, patch.file)) !== patch.sha256) throw new Error(`Patch provenance is stale: ${patch.file}`);
    }
  }
  if (!integrityOnly && unresolved.length) {
    throw new Error(`Unresolved third-party legal text; packaging blocked: ${unresolved.join(", ")}. See THIRD_PARTY_NOTICES/README.md`);
  }
  return { assets: [...assets], components: identities.size, unresolved };
}

/** Check deployed npm package identities, without importing or executing dependency code.
 * Bundled renderer inputs and native subcomponents still require artifact review.
 */
export function verifyDependencyNotices(root, nodeModulesRoots) {
  const manifest = JSON.parse(readAsset(root, noticeAssets[1]).toString("utf8"));
  const covered = new Set(manifest.components.filter((item) => !item.unresolved && item.notices.length)
    .map((item) => `${item.name}@${item.version}`));
  const visited = new Set();
  const visitedModules = new Set();
  const missing = new Set();
  const canonicalRoot = realpathSync(root);
  function modules(directory) {
    if (!existsSync(directory)) return;
    const canonicalDirectory = realpathSync(directory);
    const directoryOffset = relative(canonicalRoot, canonicalDirectory);
    if (directoryOffset === ".." || directoryOffset.startsWith(`..${sep}`) || isAbsolute(directoryOffset)) {
      throw new Error(`Dependency escapes legal-review root: ${directory}`);
    }
    if (visitedModules.has(canonicalDirectory)) return;
    visitedModules.add(canonicalDirectory);
    for (const name of readdirSync(directory)) {
      if (name === ".pnpm") {
        const store = join(directory, name);
        modules(join(store, "node_modules"));
        for (const entry of readdirSync(store)) modules(join(store, entry, "node_modules"));
        continue;
      }
      if (name.startsWith(".")) continue;
      const path = join(directory, name);
      if (name.startsWith("@")) { modules(path); continue; }
      const canonical = realpathSync(path);
      const offset = relative(canonicalRoot, canonical);
      if (offset === ".." || offset.startsWith(`..${sep}`) || isAbsolute(offset)) {
        throw new Error(`Dependency escapes legal-review root: ${path}`);
      }
      if (visited.has(canonical)) continue;
      visited.add(canonical);
      if (!existsSync(join(canonical, "package.json"))) continue;
      const pkg = JSON.parse(readFileSync(join(canonical, "package.json"), "utf8"));
      // Workspace code carries Promi's own LICENSE/NOTICE. Everything else needs an exact entry.
      if (!pkg.name?.startsWith("@promi/") && !covered.has(`${pkg.name}@${pkg.version}`)) {
        missing.add(`${pkg.name}@${pkg.version}`);
      }
      modules(join(canonical, "node_modules"));
    }
  }
  for (const directory of nodeModulesRoots) modules(join(root, directory));
  if (missing.size) throw new Error(`Deployed dependencies lack reviewed notices: ${[...missing].sort().join(", ")}`);
  return { checkedPackages: visited.size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const integrityOnly = process.argv.includes("--integrity-only");
  const result = verifyNotices(resolve(import.meta.dirname, ".."), { integrityOnly, source: true });
  console.log(JSON.stringify({ check: integrityOnly ? "integrity only — NOT release clearance" : "notice presence and integrity", ...result, assets: result.assets.length }, null, 2));
}
