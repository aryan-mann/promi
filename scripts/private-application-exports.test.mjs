import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { cleanPrivateApplicationExports } from './private-application-exports.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const read = path => JSON.parse(readFileSync(path, 'utf8'));
function file(path, contents = '// physical fixture; never executed\n') {
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents);
}
function manifest(path, value) { file(path, JSON.stringify(value, null, 2) + '\n'); }
function fixture(t, sources = false) {
  const temporary = mkdtempSync(join(tmpdir(), 'promi-export-metadata-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const root = join(temporary, 'promi');
  const core = join(root, 'packages/core');
  const runtime = join(core, 'node_modules/.pnpm/runtime/node_modules/@promi/runtime');
  const originals = {};
  for (const [name, directory] of [['core', core], ['runtime', runtime]]) {
    const original = read(join(repository, 'packages', name, 'package.json'));
    originals[name] = original;
    manifest(join(directory, 'package.json'), original);
    const targets = new Set([original.main]);
    for (const entry of Object.values(original.exports)) {
      if (typeof entry === 'string') targets.add(entry);
      else for (const target of Object.values(entry)) targets.add(target);
    }
    targets.add(original.types);
    for (const target of targets) {
      if (target && (sources || !target.startsWith('./src/'))) file(join(directory, target));
    }
  }
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  mkdirSync(join(root, 'node_modules/@promi'), { recursive: true });
  symlinkSync('../../packages/core', join(root, 'node_modules/@promi/core'));
  mkdirSync(join(core, 'node_modules/@promi'), { recursive: true });
  symlinkSync(relative(join(core, 'node_modules/@promi'), runtime), join(core, 'node_modules/@promi/runtime'));
  file(join(core, 'resolve-only.mjs'),
    'console.log(JSON.stringify(process.argv.slice(2).map(id => import.meta.resolve(id))));\n');
  return { temporary, root, core, runtime, originals };
}
function resolveOnly(core, conditions, ids) {
  // Real Node resolution, no loader, NODE_PATH, tsconfig paths or entry evaluation.
  return JSON.parse(execFileSync(process.execPath, [
    ...conditions.map(value => '--conditions=' + value), join(core, 'resolve-only.mjs'), ...ids,
  ], { cwd: core, env: {}, encoding: 'utf8' }));
}
function targetsExist(urls) { return urls.every(url => existsSync(fileURLToPath(url))); }
const roots = ['.', 'packages/core'];

test('physical compiled bundle: absent source branches fail before cleanup and resolve after it', t => {
  const { temporary, root, core, runtime, originals } = fixture(t);
  const corePath = join(core, 'package.json'), runtimePath = join(runtime, 'package.json');
  const outsideHardlink = join(temporary, 'store-package.json');
  linkSync(runtimePath, outsideHardlink);
  const originalBytes = readFileSync(outsideHardlink, 'utf8');
  const ids = Object.entries(originals).flatMap(([name, manifest]) => Object.keys(manifest.exports).map(subpath => '@promi/' + name + (subpath === '.' ? '' : subpath.slice(1))));
  assert.equal(targetsExist(resolveOnly(core, [], ids)), true);
  assert.equal(targetsExist(resolveOnly(core, ['types'], ids)), false);
  assert.equal(targetsExist(resolveOnly(core, ['development'], ids)), false);
  assert.equal(existsSync(join(runtime, 'dist/index.d.ts')), false);
  const normal = resolveOnly(core, [], ids);
  assert.equal(cleanPrivateApplicationExports(root, roots).length, 2);
  assert.deepEqual(resolveOnly(core, [], ids), normal);
  for (const conditions of [['types'], ['development'], ['types', 'development']]) {
    const resolved = resolveOnly(core, conditions, ids);
    assert.deepEqual(resolved, normal);
    assert.equal(targetsExist(resolved), true);
  }
  assert.equal(readFileSync(outsideHardlink, 'utf8'), originalBytes);
  for (const [name, path] of [['core', corePath], ['runtime', runtimePath]]) {
    const expected = structuredClone(originals[name]);
    delete expected.types;
    for (const branch of Object.values(expected.exports)) {
      if (branch && typeof branch === 'object') { delete branch.types; delete branch.development; }
    }
    assert.deepEqual(read(path), expected); // actual version, dependency and all other identity unchanged
    assert.deepEqual(read(join(repository, 'packages', name, 'package.json')), originals[name]);
  }
  assert.deepEqual(cleanPrivateApplicationExports(root, roots), []);
});

test('retains shipped source exports and workspace typing byte-for-byte', t => {
  const { root, core, runtime } = fixture(t, true);
  const before = [core, runtime].map(path => readFileSync(join(path, 'package.json'), 'utf8'));
  assert.deepEqual(cleanPrivateApplicationExports(root, roots), []);
  assert.deepEqual([core, runtime].map(path => readFileSync(join(path, 'package.json'), 'utf8')), before);
  const urls = resolveOnly(core, ['types'], ['@promi/core', '@promi/runtime']);
  assert.equal(targetsExist(urls), true);
  assert.equal(urls.every(url => url.endsWith('.ts')), true);
});

test('retains real declarations; ignores third-party, public and source-only packages', t => {
  const { root, core, runtime } = fixture(t);
  const value = read(join(runtime, 'package.json'));
  value.types = value.exports['.'].types = './dist/index.d.ts';
  file(join(runtime, 'dist/index.d.ts'), 'export {};\n');
  manifest(join(runtime, 'package.json'), value);
  const others = [
    { name: '@thirdparty/library', private: true, types: './src/missing.ts' },
    { name: '@promi/core', private: false, types: './src/missing.ts' },
    { name: '@promi/config', private: true, types: './src/index.ts', exports: { '.': './src/index.ts' } },
  ];
  const paths = others.map((value, index) => {
    const path = join(core, 'node_modules/other-' + index, 'package.json');
    manifest(path, value);
    if (index === 2) file(join(dirname(path), 'src/index.ts'));
    return path;
  });
  const before = paths.map(path => readFileSync(path, 'utf8'));
  cleanPrivateApplicationExports(root, roots);
  assert.equal(read(join(runtime, 'package.json')).types, './dist/index.d.ts');
  assert.equal(read(join(runtime, 'package.json')).exports['.'].types, './dist/index.d.ts');
  assert.deepEqual(paths.map(path => readFileSync(path, 'utf8')), before);
  assert.equal(targetsExist(resolveOnly(core, ['types'], ['@promi/runtime'])), true);
});

test('rejects escaping physical dependency links before any replacement', t => {
  const { temporary, root, core } = fixture(t);
  const before = readFileSync(join(core, 'package.json'), 'utf8');
  const outside = join(temporary, 'checkout'); mkdirSync(outside);
  symlinkSync(outside, join(core, 'node_modules/escape'));
  assert.throws(() => cleanPrivateApplicationExports(root, roots), /escapes artifact/);
  assert.equal(readFileSync(join(core, 'package.json'), 'utf8'), before);
});

test('snapshot wiring preserves captured source metadata and lock provenance', t => {
  const { root, core, runtime, originals } = fixture(t, true);
  rmSync(join(runtime, 'src'), { recursive: true });
  const captured = join(root, 'packages/runtime/package.json');
  manifest(captured, originals.runtime);
  file(join(root, 'pnpm-lock.yaml'), 'fixture lock bytes: unchanged\n');
  const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
  const coreBefore = readFileSync(join(core, 'package.json'), 'utf8');
  assert.equal(cleanPrivateApplicationExports(root, ['packages/core']).length, 1);
  assert.equal(readFileSync(join(core, 'package.json'), 'utf8'), coreBefore);
  assert.deepEqual(read(captured), originals.runtime);
  assert.equal(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'), lock);
});

test('mac deploy-root wiring normalizes only missing source branches', t => {
  const { core, runtime } = fixture(t, true);
  rmSync(join(runtime, 'src'), { recursive: true });
  const before = readFileSync(join(core, 'package.json'), 'utf8');
  assert.equal(cleanPrivateApplicationExports(core, ['.']).length, 1);
  assert.equal(readFileSync(join(core, 'package.json'), 'utf8'), before);
  assert.equal(targetsExist(resolveOnly(core, ['types'], ['@promi/core', '@promi/runtime'])), true);
});

test('does not hide a missing compiled target', t => {
  const { root, core, runtime } = fixture(t);
  const before = readFileSync(join(core, 'package.json'), 'utf8');
  rmSync(join(runtime, 'dist/index.mjs'));
  assert.throws(() => cleanPrivateApplicationExports(root, roots), /Missing compiled main/);
  assert.equal(readFileSync(join(core, 'package.json'), 'utf8'), before);
});
