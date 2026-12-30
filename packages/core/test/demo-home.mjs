import { realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

// The launcher checks before any profile writes; the core checks again before seeding.
export function checkDemoHome() {
  const root = realpathSync(process.env.HOME);
  if (dirname(root) !== realpathSync(tmpdir()) || !/^promi-demo-[a-zA-Z0-9]{6}$/.test(basename(root)) ||
      (statSync(root).mode & 0o077) || process.env.PROMI_NO_PASS ||
      process.env.PROMI_PROFILE_HOME !== join(root, 'profile') ||
      process.env.PROMI_SHARED_AGENTS_DIR !== join(root, 'agents') ||
      process.env.PROMI_RUNTIME_REGISTRY_DIR !== join(root, 'registry')) {
    throw new Error('Demo requires a private temporary home. Run pnpm demo.');
  }
  return root;
}
