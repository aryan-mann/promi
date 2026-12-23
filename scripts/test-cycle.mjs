import { execFileSync, spawn } from 'node:child_process';
import { existsSync, globSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPublicDocs, publicDocs } from './check-public-docs.mjs';

// These are behavior boundaries, not a claim that a static import graph can see
// compiled applications, dynamic plugins or the two sides of an RPC.
const areas = [
  [/^apps\/desktop\/src\/renderer\//, /\/renderer\//],
  [/^packages\/core\/src\/core\/models\/|^packages\/runtime\/src\/(?:models|native-model-[^/]+)\.ts$/, /model|provider-proxy|anthropic-auth|vault-envelope|native-web-provider/],
  [/\/system\/mcp\/|\/runtime\/src\/(?:native-)?mcp|\/native-(?:connections|mcp-)/, /mcp|connection|serviceSignIn|plugin-page-channel/i],
  [/\/core\/scheduling\/|\/runtime\/src\/(?:schedules|until)/, /schedule|until|retention-native/],
  [/\/core\/(?:security|vault)\/|\/runtime\/src\/permissions/, /security|permission|sandbox|credential|vault|approval|private-|auth|generation-toolwait/],
  [/\/system\/plugins\/|^packages\/built-in-plugins\//, /plugin|publication|mcp|built-in-plugins/],
  [/\/core\/chats\//, /chat|session|history|queue|trajectory|transcript|conversation|publication|upload/],
  [/\/core\/lifecycle\/(?!bootstrap)|^apps\/desktop\/scripts\/lifecycle-/, /lifecycle|supervisor|publication|profile-lock|launcher|recovery|host-lifetime/],
];
const slowWorkflow = /\/(lifecycle-supervisor|native-scheduled-progress)\.e2e\.test\.ts$/;
const slash = path => path.split(sep).join('/');

export function planCycle(paths, tests) {
  const selected = new Set();
  let broad = paths.length === 0;
  for (const path of paths) {
    if (path.endsWith('.test.ts') && tests.includes(path)) {
      selected.add(path);
      continue;
    }
    const matches = areas.filter(([source]) => source.test(path));
    if (!matches.length) broad = true; // shared contracts, unknown files, deletes and tooling
    for (const [, suites] of matches) {
      const files = tests.filter(test => suites.test(test));
      if (!files.length) broad = true;
      for (const file of files) selected.add(file);
    }
  }
  // Never turn a change to a slow-only file into an empty green run.
  if (![...selected].some(test => !slowWorkflow.test(test) && !/\/(?:retention-native|permission-pending-cap-native)\.test\.ts$/.test(test))) broad = true;
  const files = broad ? tests : [...selected];
  return {
    broad,
    units: files.filter(test => !test.endsWith('.e2e.test.ts')),
    workflows: files.filter(test => test.endsWith('.e2e.test.ts') && !slowWorkflow.test(test)),
  };
}

function changes() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).split('\0').filter(Boolean);
  if (!existsSync('.git')) return []; // exported source snapshot
  return [...new Set([...git('diff', '--no-renames', '--name-only', '-z', 'HEAD', '--'),
    ...git('ls-files', '-z', '--others', '--exclude-standard')])];
}

async function main(args) {
  const started = performance.now();
  const preview = args.includes('--plan');
  const explicit = args.filter(arg => arg !== '--plan' && arg !== '--');
  const paths = explicit.length ? explicit.map(path => {
    const local = slash(relative(process.cwd(), resolve(path)));
    if (path.startsWith('-') || local === '..' || local.startsWith('../') || !existsSync(local)) throw new Error(`Expected a repository file: ${path}`);
    return local;
  }) : changes();
  // Plain guides need link validation, not a runtime rebuild. Packaged product
  // and developer guides still go through the code path and core asset build.
  const guides = paths.filter(path => path.endsWith('.md') && existsSync(path) &&
    (publicDocs.includes(path) || path.startsWith('docs/')) && !path.startsWith('docs/development/'));
  if (guides.length) {
    console.log(`Checking relative link targets in public guides and ${guides.length} edited guide(s).`);
    if (!preview) {
      const issues = checkPublicDocs(process.cwd(), new Set([...publicDocs, ...guides]));
      if (issues.length) throw new Error(JSON.stringify(issues, null, 2));
    }
    if (guides.length === paths.length) return;
  }
  const tests = globSync(['packages/*/{src,test}/**/*.test.ts', 'apps/desktop/src/**/*.test.ts']).map(slash).sort();
  if (!tests.length) throw new Error('No tests discovered; run from repository root');
  const { broad, units, workflows } = planCycle(paths.filter(path => !guides.includes(path)), tests);
  console.log(`Development check: ${broad ? 'broad fallback' : 'focused'} (${paths.length} paths); typecheck, ${units.length} unit files, ${workflows.length} workflow files.`);
  console.log('Deferred to pnpm test:full: stress cases, real-time scheduled wake and supervisor rebuild/recovery. Not a push gate.');
  if (preview) return console.log([...units, ...workflows].join('\n'));

  const running = new Set();
  let interrupted = false;
  function stop(signal) {
    interrupted = true;
    for (const child of running) {
      try {
        if (!child.pid) continue;
        if (process.platform === 'win32') child.kill(signal);
        else process.kill(-child.pid, signal); // only the process group we created
      } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
  const deadline = setTimeout(() => {
    console.error('Development budget exhausted. INCOMPLETE, not a pass. Specify the files for this edit or run the full gate separately.');
    stop('SIGTERM');
  }, Math.max(0, 175_000 - (performance.now() - started)));
  const force = setTimeout(() => stop('SIGKILL'), Math.max(0, 179_000 - (performance.now() - started)));
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => stop('SIGTERM'));
  function run(...argv) {
    if (interrupted) return Promise.resolve(false);
    return new Promise(resolveRun => {
      const child = spawn('pnpm', argv, {
        stdio: 'inherit', detached: process.platform !== 'win32',
        env: { ...process.env, TMPDIR: process.platform === 'darwin' ? '/private/tmp' : realpathSync(tmpdir()) },
      });
      running.add(child);
      child.on('error', error => console.error(error.message));
      child.once('close', code => { running.delete(child); resolveRun(code === 0); });
    });
  }
  try {
    const [types, built] = await Promise.all([run('typecheck'), run('--filter', '@promi/core', 'build')]);
    if (!types || !built) return void (process.exitCode = 1);
    const results = await Promise.all([
      units.length && run('exec', 'vitest', '--run', '--tagsFilter=!stress', ...(broad ? [] : units)),
      workflows.length && run('exec', 'vitest', '--run', '--config', 'vitest.e2e.config.ts', ...workflows),
    ]);
    if (interrupted || results.includes(false)) process.exitCode = 1;
  } finally {
    clearTimeout(deadline); clearTimeout(force);
    console.log(`Development check ${process.exitCode ? 'failed or incomplete' : 'passed'} in ${((performance.now() - started) / 1000).toFixed(1)}s.`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
