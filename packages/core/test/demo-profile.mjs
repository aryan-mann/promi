// Dev launcher child, never part of a production core. Only the model is scripted.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fauxProvider } from '@promi/runtime/models';
import { openNativeApplication, createAppPaths } from '../dist/native-bootstrap.mjs';
import { checkDemoHome } from './demo-home.mjs';
import { seedDemo, scriptedReplies } from './demo-data.mjs';

const parent = process.ppid;
const home = checkDemoHome();
if (process.stdout.isTTY || !process.env.PROMI_RUNTIME_MANIFEST) throw new Error('Run pnpm demo.');
const marker = join(home, 'seeded');
const faux = fauxProvider({ provider: 'demo', models: [{ id: 'preview', name: 'Demo · scripted replies', input: ['text', 'image'] }], tokensPerSecond: Infinity });
let app;
let stage = 'opening the profile';
try {
  const paths = createAppPaths();
  app = await openNativeApplication({ paths, scriptedProviders: [faux.provider] });
  if (!existsSync(marker)) {
    stage = 'preparing examples';
    await seedDemo(app.connection, paths, faux);
    writeFileSync(marker, '1', { flag: 'wx', mode: 0o600 });
  }
  scriptedReplies(faux);
  process.stdout.write(`${JSON.stringify({ type: 'promi-core-ready', ...app.connection })}\n`);
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    clearInterval(watch);
    try { await app.close(); } catch { process.exitCode = 1; }
  };
  const watch = setInterval(() => { if (parent !== process.ppid) void stop(); }, 1000).unref();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch {
  console.error(`Demo stopped while ${stage}.`);
  await app?.close().catch(() => {});
  process.exitCode = 1;
}
