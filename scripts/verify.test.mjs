import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { capture, checkSnapshot } from './verify-source.mjs';

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'verify-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'repo');
  const env = { HOME: dir, PATH: [dir, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter) };
  execFileSync('git', ['init', '-q', root], { env });
  writeFileSync(join(root, '.gitignore'), '.env\nnode_modules/\n');
  writeFileSync(join(root, '.env'), 'ignored');
  writeFileSync(join(root, 'input file'), 'first');
  return { root, dir, env };
}

test('snapshot covers untracked bytes, additions, deletions and modes, without Git state or links', t => {
  const { root, dir } = fixture(t);
  const dest = join(dir, 'candidate');
  const { source } = capture(root, dest);
  checkSnapshot(dest, source);
  assert.equal(existsSync(join(dest, '.env')), false);
  assert.equal(existsSync(join(dest, '.git')), false);
  assert.equal(existsSync(join(root, '.git/index')), false);
  const file = join(root, 'input file');
  chmodSync(file, 0o755);
  assert.notEqual(capture(root).source, source);
  rmSync(file);
  assert.notEqual(capture(root).source, source);
  symlinkSync(join(dir, 'candidate/input file'), file);
  assert.throws(() => capture(root), /regular source/);
  writeFileSync(join(dest, 'new-test.ts'), 'extra');
  assert.throws(() => checkSnapshot(dest, source), /source changed/);
});

// Run the real CLI against a disposable repository. The pnpm stand-in records
// commands and cwd; no installation, Vitest run or application is involved.
test('only a complete exact pass is reusable; fail fast, clean up and refuse drift', t => {
  const { root, dir, env } = fixture(t);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts);
  for (const name of ['verify.mjs', 'verify-source.mjs']) copyFileSync(join(import.meta.dirname, name), join(scripts, name));
  for (const name of ['third-party-notices.mjs', 'check-public-docs.mjs', 'pi-version-policy.mjs',
    'check-public-docs.test.mjs', 'verify.test.mjs', 'install.sh']) writeFileSync(join(scripts, name), '');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@1.2.3' }));
  const trace = join(dir, 'trace');
  const pnpm = join(dir, 'pnpm');
  writeFileSync(pnpm, `#!/bin/sh
if [ "$1" = --version ]; then echo 1.2.3; exit 0; fi
[ -z "$UNRELATED" ] && [ ! -e .git ] && [ ! -e .env ] || exit 2
echo "$PWD $*" >> "$(dirname "$0")/trace"
if [ "$1" = typecheck ]; then
  case "$(cat 'input file')" in fail) exit 3;; drift) echo changed > 'input file';; esac
fi
`, { mode: 0o755 });
  function run(...args) {
    const result = spawnSync(process.execPath, ['scripts/verify.mjs', ...args], {
      env: { ...env, UNRELATED: 'not-forwarded' }, cwd: root, encoding: 'utf8',
    });
    assert.equal(result.signal, null);
    return result;
  }
  const file = join(root, '.git/promi-verify/full.json');
  const receipt = () => JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(run('--full', 'input file').status, 1);
  assert.equal(run('--plan', '--full').status, 0);
  assert.equal(existsSync(trace), false);
  assert.equal(existsSync(file), false);
  const pass = run('--full');
  assert.equal(pass.status, 0, pass.stderr);
  const first = readFileSync(trace, 'utf8');
  assert.match(first, /install --frozen-lockfile.*clone-or-copy.*\n.* typecheck\n.* test:full\n/);
  assert.equal(existsSync(dirname(first.split(' install')[0])), false);
  assert.match(run('--full').stdout, /Reusing full pass/);
  assert.equal(readFileSync(trace, 'utf8'), first);
  const complete = receipt();
  writeFileSync(file, JSON.stringify({ ...complete, steps: complete.steps.slice(0, -1) }));
  assert.match(run('--status').stdout, /incomplete.*not reusable/);
  writeFileSync(file, JSON.stringify(complete));
  writeFileSync(pnpm, '\n# changed tool\n', { flag: 'a' });
  assert.match(run('--status').stdout, /environment changed/);
  writeFileSync(join(root, 'input file'), 'fail');
  assert.match(run('--status').stdout, /source changed/);
  assert.equal(run('--full').status, 1);
  assert.equal(receipt().state, 'failed');
  assert.equal(receipt().steps.at(-1).exit, 3);
  writeFileSync(join(root, 'input file'), 'drift');
  assert.match(run('--full').stderr, /Frozen source changed/);
  assert.equal(receipt().state, 'failed');
  assert.equal(readFileSync(join(root, 'input file'), 'utf8'), 'drift');
  writeFileSync(join(scripts, 'third-party-notices.mjs'), 'process.exitCode = 1;');
  assert.equal(run('--full').status, 1);
  assert.equal(receipt().steps.length, 1);
  assert.equal(existsSync(join(root, '.git/index')), false);
});
