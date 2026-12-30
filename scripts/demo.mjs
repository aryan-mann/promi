// Run the real development launcher against an independent, disposable home.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { realpathSync } from 'node:fs';

const cwd = resolve(import.meta.dirname, '..');
const temp = process.platform === 'darwin' ? '/private/tmp' : realpathSync(tmpdir());
const home = await mkdtemp(join(temp, 'promi-demo-'));
try {
  const child = spawn(process.execPath, ['apps/desktop/scripts/dev-browser.mjs', '--demo'], {
    cwd, stdio: 'inherit', env: {
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`, HOME: home, TMPDIR: temp,
      XDG_CONFIG_HOME: join(home, 'config'), XDG_CACHE_HOME: join(home, 'cache'),
      XDG_STATE_HOME: join(home, 'state'), XDG_DATA_HOME: join(home, 'data'),
      PROMI_PROFILE_HOME: join(home, 'profile'), PROMI_SHARED_AGENTS_DIR: join(home, 'agents'),
      PROMI_RUNTIME_REGISTRY_DIR: join(home, 'registry'), PROMI_MAIN_CHAT_GREETING: '0',
      PROMI_TAILSCALE_PORT: process.env.PROMI_TAILSCALE_PORT?.trim() || '55557',
      ...(process.env.TAILSCALE_BIN ? { TAILSCALE_BIN: process.env.TAILSCALE_BIN } : {}),
      ...(process.platform === 'darwin' ? { TAILSCALE_BE_CLI: '1' } : {}),
      PI_OFFLINE: '1',
    },
  });
  const stop = () => child.kill('SIGTERM');
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
} finally {
  await rm(home, { recursive: true, force: true });
}
