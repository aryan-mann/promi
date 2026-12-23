import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBuiltin } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { nativeBuildGraph } from '../native-build-graph.js';
import { assertNativePackageClosure, nativeProductionGraph } from '../../../scripts/native-production-closure.mjs';

// ALL UNRUN. Builds fixtures only; never starts Promi or imports CAG.
const roots: string[] = [];
function scratch() { const root = mkdtempSync(join(tmpdir(), 'native-closure-')); roots.push(root); return root; }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const cag = '@earendil-works/pi-coding-agent';

describe('external execution graph rejection', () => {
  for (const [name, source] of [
    ['static root', `import { value } from '${cag}'; console.log(value);`],
    ['static helper', `export { value } from '${cag}/dist/core/session-manager.js';`],
    ['dynamic root', `export const load = () => import('${cag}');`],
    ['dynamic helper', `export const load = () => import('${cag}/dist/core/resource-loader.js');`],
  ] as const) {
    for (const mode of ['default', 'shared-distribution-audit']) it(`${mode}: rejects ${name} marked external`, async () => {
      const root = scratch();
      writeFileSync(join(root, 'entry.mjs'), source);
      writeFileSync(join(root, 'empty.mjs'), 'export const ready = true;');
      await expect(build({ configFile: false, root, logLevel: 'silent',
        plugins: [mode === 'default' ? nativeBuildGraph() : nativeProductionGraph()],
        build: { write: false, minify: false, lib: { entry: {
          serve: join(root, 'entry.mjs'), 'native-bootstrap': join(root, 'empty.mjs'),
          'prepare-native-profile': fileURLToPath(new URL('../src/core/lifecycle/prepare-profile.ts', import.meta.url)),
          'native-main-chat': join(root, 'empty.mjs'),
          'native-electron': join(root, 'empty.mjs'),
          'human-private-stage': join(root, 'empty.mjs'),
        }, formats: ['es'] }, rollupOptions: { external: id => isBuiltin(id) || id === '@promi/runtime/profile-lock' || id === cag || id.startsWith(cag + '/') } },
      })).rejects.toThrow(/Coding Agent/);
    });
  }
  it('does not reject inert prose or a supported native external', async () => {
    const root = scratch();
    writeFileSync(join(root, 'entry.mjs'), `import { basename } from 'node:path'; export const value = basename('${cag}');`);
    await expect(build({ configFile: false, root, logLevel: 'silent', plugins: [nativeProductionGraph()],
      build: { write: false, lib: { entry: join(root, 'entry.mjs'), formats: ['es'] }, rollupOptions: { external: ['node:path'] } },
    })).resolves.toBeDefined();
  });
});

describe('physical production package closure', () => {
  function manifest(root: string, path: string, name: string) {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, 'package.json'), JSON.stringify({ name, version: '1.4.0' }));
  }
  for (const location of ['node_modules/@earendil-works/pi-coding-agent',
    'node_modules/adapter/node_modules/@earendil-works/pi-coding-agent',
    'node_modules/.pnpm/@earendil-works+pi-coding-agent@1.4.0/node_modules/@earendil-works/pi-coding-agent']) {
    it(`rejects unused physical CAG at ${location}`, () => {
      const root = scratch(); manifest(root, location, cag);
      expect(() => assertNativePackageClosure(root)).toThrow(/Physical Coding Agent/);
    });
  }
  it('accepts native-only packages and internal symlinks; rejects escaping links', () => {
    const root = scratch(); manifest(root, 'node_modules/@promi/runtime', '@promi/runtime');
    symlinkSync('@promi/runtime', join(root, 'node_modules/runtime-link'));
    expect(() => assertNativePackageClosure(root)).not.toThrow();
    symlinkSync(scratch(), join(root, 'node_modules/escape'));
    expect(() => assertNativePackageClosure(root)).toThrow(/escapes closure/);
  });
});
