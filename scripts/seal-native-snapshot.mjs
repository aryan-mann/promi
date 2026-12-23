import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertNativePackageClosure } from './native-production-closure.mjs';
import { cleanPrivateApplicationExports } from './private-application-exports.mjs';

/** Called only for an inactive, privately installed candidate after compilation.
 * Retain captured source/lockfiles, but never activate the development installation.
 * Source inventory already omits node_modules; no live checkout is changed. */
export async function sealNativeSnapshot(snapshotRoot, run, signal, onLog) {
  const temporary = await fs.mkdtemp(join(tmpdir(), 'promi-native-production-'));
  try {
    const deployed = join(temporary, 'core');
    await run('pnpm', ['--node-linker=isolated', '--config.allow-unused-patches=true', '--filter', '@promi/core',
      'deploy', '--prod', '--legacy', deployed], snapshotRoot, signal, onLog);
    assertNativePackageClosure(deployed);
    async function removeBuildDependencies(directory) {
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (entry.name === 'node_modules') await fs.rm(join(directory, entry.name), { recursive: true, force: true });
        else if (entry.isDirectory()) await removeBuildDependencies(join(directory, entry.name));
      }
    }
    await removeBuildDependencies(snapshotRoot);
    // pnpm's install links dependency skills as pnpm-* under .agents/skills and .claude/skills into node_modules.
    // Those installation artifacts (also omitted from source capture) now dangle.
    for (const skills of [join(snapshotRoot, '.agents', 'skills'), join(snapshotRoot, '.claude', 'skills')]) {
      for (const name of await fs.readdir(skills).catch(() => [])) {
        if (name.startsWith('pnpm-') && (await fs.lstat(join(skills, name))).isSymbolicLink()) await fs.unlink(join(skills, name));
      }
    }
    await fs.cp(join(deployed, 'node_modules'), join(snapshotRoot, 'packages/core/node_modules'), {
      recursive: true, verbatimSymlinks: true,
    });
    // After the final copy, not in the pnpm deploy/store. Captured source
    // manifests retain their existing source targets; only absent branches go.
    cleanPrivateApplicationExports(snapshotRoot, ['packages/core']);
    assertNativePackageClosure(snapshotRoot);
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}
