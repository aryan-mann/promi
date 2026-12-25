import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function git(root, ...args) {
  return execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME },
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
}

// Never follow a source link (including a replaced parent), stage files, run clean
// filters, or copy the installation. The working file wins over its index entry.
export function capture(root, destination) {
  if (git(root, 'ls-files', '-u', '-z')) throw new Error('Resolve unmerged files before verifying.');
  const names = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard');
  if (names.includes('\uFFFD')) throw new Error('Expected UTF-8 repository paths.');
  const files = new Set(names.split('\0').filter(Boolean));
  const entries = [];
  const blobs = [];
  for (const name of [...files].sort()) {
    if (/(^|\/)(?:\.git|node_modules)(\/|$)/i.test(name) ||
        /(^|\/)(?:\.npmrc|\.env(?!\.example$)(?:\..*)?|auth\.json|credentials\.json|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx))$/i.test(name)) {
      throw new Error('Refusing private or installation files in source; review git status.');
    }
    const path = join(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue; // tracked deletion
    if (!stat.isFile() || realpathSync(path) !== path) throw new Error(`Expected a regular source file: ${name}`);
    const bytes = readFileSync(path);
    const executable = Boolean(stat.mode & 0o100);
    entries.push([name, executable, digest(bytes)]);
    // Compare raw blobs and Git modes, not stat-cache hints or a dirty-tree flag.
    const blob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    blobs.push(`${executable ? '100755' : '100644'} blob ${blob}\t${name}`);
    if (destination) {
      const target = join(destination, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' });
      chmodSync(target, executable ? 0o755 : 0o644);
    }
  }
  return { source: digest(JSON.stringify(entries)), count: entries.length, blobs };
}

export function matchesHead(root, { blobs }) {
  const head = git(root, 'rev-parse', '--revs-only', 'HEAD').trim();
  if (!head) return false;
  const tree = git(root, 'ls-tree', '-rz', head).split('\0').filter(Boolean);
  const expected = new Set(tree);
  return expected.size === blobs.length && blobs.every(blob => expected.has(blob));
}

// Check the *plain* tree independently of subsequent checkout/index edits. Only
// installation and build products are allowed to appear between gate commands.
export function checkSnapshot(root, source) {
  const entries = [];
  function walk(dir) {
    for (const file of readdirSync(join(root, dir), { withFileTypes: true })) {
      const name = dir ? `${dir}/${file.name}` : file.name;
      if (file.isDirectory() && ['node_modules', 'dist', 'out', '.vite', 'coverage', 'core-deploy'].includes(file.name)) continue;
      if (file.isSymbolicLink() && /^\.(agents|claude)\/skills\/pnpm-[^/]+$/.test(name)) continue;
      if (file.isFile() && name.endsWith('.tsbuildinfo')) continue;
      if (file.isDirectory()) walk(name);
      else if (file.isFile()) {
        const path = join(root, name);
        entries.push([name, Boolean(lstatSync(path).mode & 0o100), digest(readFileSync(path))]);
      } else throw new Error(`Unexpected snapshot entry: ${name}`);
    }
  }
  walk('');
  entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (digest(JSON.stringify(entries)) !== source) throw new Error('Frozen source changed during verification.');
}
