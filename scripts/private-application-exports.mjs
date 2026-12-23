import {
  lstatSync, openSync, closeSync, writeFileSync, renameSync, unlinkSync,
  readFileSync, readdirSync, realpathSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

// These two owned, private applications have compiled exports and source-only
// typing branches. This is NOT a declaration build or an SDK publication step.
const ownedCompiledPackages = new Set(['@promi/core', '@promi/runtime']);
const contained = (root, path) => {
  const offset = relative(root, path);
  return offset !== '..' && !offset.startsWith('..' + sep) && !isAbsolute(offset);
};

/** Inactive artifact ONLY, after its final copy/rebase. Never pass a checkout or
 * pnpm store. packageRoots are relative to artifactRoot; inspect their manifests
 * and physical node_modules (including hidden stores), NOT captured source trees.
 * Validate every visited link and plan every edit before replacing any metadata.
 * Atomic replacement breaks package.json hardlinks instead of changing store bytes.
 */
export function cleanPrivateApplicationExports(artifactRoot, packageRoots) {
  const base = realpathSync(artifactRoot), seen = new Set(), manifests = new Set();
  function canonical(path) {
    const result = realpathSync(path);
    if (!contained(base, result)) throw new Error('Export metadata path escapes artifact: ' + path);
    return result;
  }
  function walk(path) {
    const actual = canonical(path);
    if (seen.has(actual)) return;
    seen.add(actual);
    const stat = lstatSync(actual);
    if (stat.isDirectory()) {
      for (const name of readdirSync(actual)) walk(join(actual, name));
    } else if (stat.isFile() && path.endsWith(sep + 'package.json')) manifests.add(actual);
  }
  function optional(path, visit) {
    // lstat distinguishes an absent path from a dangling or escaping symlink.
    try { lstatSync(path); } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    visit(path);
  }
  for (const root of packageRoots) {
    const path = resolve(base, root);
    if (!contained(base, path)) throw new Error('Package root escapes artifact: ' + root);
    const actual = canonical(path);
    optional(join(actual, 'package.json'), path => manifests.add(canonical(path)));
    optional(join(actual, 'node_modules'), walk);
  }
  const plans = [];
  for (const path of manifests) {
    const original = readFileSync(path, 'utf8'), manifest = JSON.parse(original);
    if (manifest.private !== true || !ownedCompiledPackages.has(manifest.name)) continue;
    const packageRoot = dirname(path);
    function exists(target) {
      if (typeof target !== 'string' || !target.startsWith('./') || target.includes('*')) return false;
      const file = resolve(packageRoot, target);
      if (!contained(packageRoot, file)) throw new Error('Export target escapes package: ' + target);
      try { return lstatSync(canonical(file)).isFile(); } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    }
    const absentSource = target => typeof target === 'string' && target.startsWith('./src/') && !exists(target);
    let changed = false;
    if (absentSource(manifest.types)) {
      if (!exists(manifest.main) || !manifest.main.endsWith('.mjs')) throw new Error('Missing compiled main: ' + path);
      delete manifest.types;
      changed = true;
    }
    for (const [subpath, branches] of Object.entries(manifest.exports ?? {})) {
      if (!subpath.startsWith('.') || !branches || typeof branches !== 'object' || Array.isArray(branches)) continue;
      for (const condition of ['types', 'development']) {
        if (!absentSource(branches[condition])) continue;
        if (!exists(branches.import) || !branches.import.endsWith('.mjs')) {
          throw new Error('Missing compiled import for ' + subpath + ': ' + path);
        }
        delete branches[condition];
        changed = true;
      }
    }
    if (changed) plans.push({ path, contents: JSON.stringify(manifest, null, 2) + '\n' });
  }
  for (const { path, contents } of plans) {
    const temporary = join(dirname(path), '.package-json-' + randomUUID());
    let fd;
    try {
      fd = openSync(temporary, 'wx', lstatSync(path).mode & 0o777);
      writeFileSync(fd, contents);
      closeSync(fd); fd = undefined;
      renameSync(temporary, path);
    } finally {
      if (fd !== undefined) closeSync(fd);
      try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return plans.map(({ path }) => relative(base, path));
}
