import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { availableParallelism, hostname, release, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { capture, checkSnapshot, digest, git, matchesHead } from './verify-source.mjs';

const root = resolve(import.meta.dirname, '..');
const temporary = process.platform === 'darwin' ? '/private/tmp' : realpathSync(tmpdir());
const preflight = [
  ['node', 'scripts/third-party-notices.mjs'],
  ['node', 'scripts/check-public-docs.mjs'],
  ['node', 'scripts/pi-version-policy.mjs'],
];
const gate = [
  ...preflight,
  ['sh', '-n', 'scripts/install.sh'],
  ['node', '--test', 'scripts/check-public-docs.test.mjs', 'scripts/verify.test.mjs'],
  ['pnpm', 'install', '--frozen-lockfile', '--prefer-offline', '--prod=false', '--pm-on-fail=error', '--no-runtime',
    '--config.package-import-method=clone-or-copy', '--config.node-linker=isolated',
    '--config.enable-global-virtual-store=false', '--config.virtual-store-type=project', '--config.virtual-store-dir=node_modules/.pnpm'],
  ['pnpm', 'typecheck'],
  ['pnpm', 'test:full'],
];
const label = command => command.join(' ');
const usage = 'pnpm verify [--plan] [paths... | --full]  ·  pnpm verify --status';

// No provider variables, lifecycle options, test filters, or live checkout bins.
// HOME is always a fresh directory; the pnpm content store can still be shared.
function environment() {
  const paths = process.env.PATH.split(delimiter).filter(p => isAbsolute(p) && !p.includes('/node_modules/'));
  const env = {
    PATH: [...new Set(paths)].join(delimiter),
    TMPDIR: temporary, CI: '1', LANG: 'en_US.UTF-8', ELECTRON_SKIP_BINARY_DOWNLOAD: '1',
    GIT_OPTIONAL_LOCKS: '0', pnpm_config_pm_on_fail: 'error',
  };
  if (process.env.PNPM_HOME) env.pnpm_config_store_dir = join(process.env.PNPM_HOME, 'store');
  return env;
}

function toolchain(env) {
  const options = { cwd: root, env, encoding: 'utf8' };
  if (execFileSync('node', ['-p', 'process.execPath'], options).trim() !== process.execPath) {
    throw new Error('Use the same Node executable for pnpm and verification.');
  }
  const pnpm = execFileSync('pnpm', ['--version'], options).trim();
  const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 19) || `pnpm@${pnpm}` !== packageManager) {
    throw new Error(`Expected Node >=22.19.0 and ${packageManager}; found ${process.version} and pnpm ${pnpm}.`);
  }
  const tool = env.PATH.split(delimiter).map(p => join(p, 'pnpm')).find(existsSync);
  const fingerprint = digest(JSON.stringify([
    process.version, process.platform, process.arch, release(), hostname(), process.getuid?.(), process.umask(), availableParallelism(),
    process.execPath, digest(readFileSync(process.execPath)), pnpm, realpathSync(tool), digest(readFileSync(tool)),
    { ...env, HOME: '<temporary>' }, gate,
  ]));
  return { fingerprint, node: process.version, pnpm, platform: `${process.platform}-${process.arch}` };
}

function readResult(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return;
    throw error;
  }
}

function completeFull(result) {
  return result?.mode === 'full' && result.state === 'passed' && Boolean(result.finished) &&
    Array.isArray(result.steps) && result.steps.length === gate.length &&
    gate.every((command, i) => result.steps[i]?.command === label(command) && result.steps[i].exit === 0);
}

function show(mode, result, source, fingerprint) {
  if (!result) return console.log(`${mode}: no result`);
  const stale = result.source !== source ? 'source changed' : result.fingerprint !== fingerprint ? 'environment changed' : '';
  let state = result.state;
  if (state === 'running' && Number.isSafeInteger(result.pid) && result.pid > 0) {
    try { process.kill(result.pid, 0); state += ` (pid ${result.pid})`; }
    catch { state = 'interrupted'; }
  }
  const complete = mode === 'full' && completeFull(result);
  if (mode === 'full' && state === 'passed' && !complete) state = 'incomplete';
  const validity = stale || (complete ? 'reusable' : 'not reusable');
  console.log(`${mode}: ${state} · ${result.source?.slice(0, 12)} · ${result.started} · ${validity}`);
  if (result.scratch) console.log(`  scratch: ${result.scratch}`);
  for (const step of result.steps ?? []) {
    console.log(`  ${step.exit === 0 ? 'pass' : step.ms == null ? 'unfinished' : 'failed'}  ${step.command}  ${step.ms ?? '-'}ms`);
  }
}

let interrupted = false;
let child;
function interrupt() {
  interrupted = true;
  if (!child?.pid) return;
  try {
    if (process.platform === 'win32') child.kill();
    else process.kill(-child.pid, 'SIGTERM'); // only the group created below
  } catch (error) { if (error.code !== 'ESRCH') throw error; }
}

function run([command, ...args], cwd, env) {
  if (interrupted) throw new Error('Verification interrupted.');
  return new Promise((done, fail) => {
    child = spawn(command, args, { cwd, env, stdio: 'inherit', detached: process.platform !== 'win32' });
    child.once('error', fail);
    child.once('close', code => { child = undefined; done(code); });
  });
}

async function main() {
  const { values: { full, plan, status, help }, positionals } = parseArgs({
    options: { full: { type: 'boolean' }, plan: { type: 'boolean' }, status: { type: 'boolean' }, help: { type: 'boolean' } },
    allowPositionals: true,
  });
  if (help) return console.log(usage);
  if ((status && (full || plan || positionals.length)) || (full && positionals.length) || positionals.some(p => p.startsWith('-'))) {
    throw new Error(usage);
  }
  const mode = full ? 'full' : 'edit';
  const commands = full ? gate : [...preflight, ['pnpm', 'test', ...positionals]];
  if (git(root, 'rev-parse', '--show-prefix').trim()) throw new Error('Expected the Promi Git root.');
  const stateDir = resolve(root, git(root, 'rev-parse', '--git-path', 'promi-verify').trim());
  const file = join(stateDir, `${mode}.json`);
  const scratch = mkdtempSync(join(temporary, 'promi-verify-'));
  const env = { ...environment(), HOME: join(scratch, 'home') };
  const lock = join(stateDir, `${mode}.lock`);
  let locked = false;
  let result;
  function save() {
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
    renameSync(temp, file);
  }
  try {
    mkdirSync(env.HOME);
    const tools = toolchain(env);
    const candidate = capture(root);
    const { source, count } = candidate;
    console.log(`Node ${tools.node} · pnpm ${tools.pnpm} · ${tools.platform} · environment ${tools.fingerprint.slice(0, 12)}`);
    console.log(`Source ${source} · ${count} files · ${matchesHead(root, candidate) ? 'matches HEAD' : 'differs from HEAD'}`);
    if (status) {
      for (const kind of ['edit', 'full']) show(kind, readResult(join(stateDir, `${kind}.json`)), source, tools.fingerprint);
      return;
    }
    if (plan) {
      console.log(full ? 'Full: isolated frozen candidate; reuse only an exact completed pass.' : 'Edit: installed checkout; not a push gate.');
      for (const command of commands) console.log(`  ${label(command)}`);
      if (full) show(mode, readResult(file), source, tools.fingerprint);
      else if (await run(['pnpm', 'test', '--plan', ...positionals], root, env) !== 0) throw new Error('Cannot plan edit check.');
      return;
    }
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    try { writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if (error.code === 'EEXIST') throw new Error(`Check pnpm verify --status; existing lock: ${lock}`);
      throw error;
    }
    locked = true;
    const last = readResult(file);
    if (full && completeFull(last) && last.source === source && last.fingerprint === tools.fingerprint) {
      if (capture(root).source !== source) throw new Error('Checkout changed before reuse.');
      console.log(`Reusing full pass from ${last.started}.`);
      return;
    }
    result = { mode, source, ...tools, pid: process.pid, scratch, started: new Date().toISOString(), state: 'running', steps: [] };
    save();
    const cwd = full ? join(scratch, 'source') : root;
    if (full) {
      if (capture(root, cwd).source !== source) throw new Error('Checkout changed during capture.');
      checkSnapshot(cwd, source);
    }
    for (const command of commands) {
      const step = { command: label(command) };
      result.steps.push(step);
      save();
      console.log(`\n> ${step.command}`);
      const start = performance.now();
      step.exit = await run(command, cwd, env);
      step.ms = Math.round(performance.now() - start);
      if (interrupted || step.exit !== 0) throw new Error(`Failed or incomplete: ${step.command}`);
      if (full && command[0] === 'pnpm') checkSnapshot(cwd, source);
    }
    if (full && toolchain(env).fingerprint !== tools.fingerprint) throw new Error('Toolchain changed during verification.');
    result.state = 'passed';
  } finally {
    try {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
      if (result) {
        if (result.state === 'passed' && capture(root).source !== result.source) {
          result.state = 'stale';
          process.exitCode = 1;
          console.error('Checkout changed; results do not verify the current tree.');
        }
        if (interrupted || result.state === 'running') result.state = 'failed';
        delete result.scratch;
        result.finished = new Date().toISOString();
        save();
        console.log(`${mode} ${result.state} · ${file}${full ? '' : ' · full verification required before push'}`);
      }
    } finally {
      if (locked) rmSync(lock);
    }
  }
}

if (import.meta.main) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, interrupt);
  try { await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
  if (interrupted) process.exitCode = 1;
}
