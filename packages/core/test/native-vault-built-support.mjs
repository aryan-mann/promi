// ALL UNRUN. Helpers own only fresh private synthetic paths. No fixture crypto override.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtinProviders } from '@promi/runtime/models';
import * as real from '../test-dist/native-vault-built-fixture.mjs';
export { real, assert, fs, join };
export const A = 'synthetic-password-A', B = 'synthetic-password-B', N = 'synthetic-password-native';
export const REF = '{{fixture.api_key}}', OLD = 'synthetic-old-consumer', NEW = 'synthetic-native-consumer';
export const privateEntry = { schemaVersion: 1, revision: 37, value: { references: { 'model:openai': REF } } };
export const projectedModels = { schemaVersion: 1, revision: 9, value: {
  providerOverrides: Object.fromEntries(builtinProviders().map(p => [p.id, false])), modelOverrides: {},
} };
export function patch(name, replacement) {
  const original = fs[name]; fs[name] = replacement(original); syncBuiltinESMExports();
  return () => { fs[name] = original; syncBuiltinESMExports(); };
}
export async function fixture({ absentConfig = false } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'native-vault-built-')));
  fs.chmodSync(base, 0o700);
  const savedEnv = { ...process.env }, savedFetch = globalThis.fetch;
  // Standalone parent invocation only. No borrowed environment credential discovery.
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, { HOME: base, PI_OFFLINE: '1', PROMI_MAIN_CHAT_GREETING: '0',
    PROMI_PROFILE_HOME: join(base, 'profile'), PROMI_SHARED_AGENTS_DIR: join(base, 'agents'),
    PROMI_RUNTIME_REGISTRY_DIR: join(base, 'registry') });
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('No account/network calls in vault acceptance'); };
  const paths = real.createAppPaths({ env: process.env });
  assert.equal(paths.root, join(base, 'profile'), 'Use the genuine explicit-profile resolver branch, not home-default selection');
  let lock = real.claimNativeProfile(paths);
  const owners = new Set();
  const keep = x => { owners.add(x); return x; };
  const archive = join(paths.root, 'private-legacy-archive', 'profile');
  fs.mkdirSync(paths.agentDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
  const source = join(archive, 'credentials.age.json');
  const codec = new real.WorkerVaultCodec();
  const old = keep(new real.CredentialVault({ path: source, codec }));
  await old.setup(A);
  const entry = await old.create({ key: 'fixture.api_key', value: 'SYNTHETIC-NO-ACCOUNT', description: 'synthetic metadata', hints: ['fixture'], expectedRevision: 0 });
  await old.bind(OLD, REF, 1);
  const prepared = await old.prepareHardwareEnrollment(A, (await old.status()).epoch);
  const envelope = real.parseVaultEnvelope(fs.readFileSync(source, 'utf8'));
  const payload = JSON.parse(await codec.openWithIdentity(prepared.identity, envelope.dataCapsule));
  // Authenticated synthetic opaque DATA only: NOT valid PRF/device/enrollment acceptance.
  payload.hardware = { capsule: 'synthetic-opaque-hardware-DATA', credentialId: 'synthetic-device-DATA' };
  envelope.hardwareCapsule = payload.hardware.capsule;
  envelope.dataCapsule = await codec.sealWithIdentity(prepared.identity, JSON.stringify(payload));
  fs.writeFileSync(source, JSON.stringify(envelope), { mode: 0o600 });
  const authenticA = fs.readFileSync(source); old.close();
  const changed = keep(new real.CredentialVault({ path: source }));
  await changed.unlockWithPassword(A, (await changed.status()).epoch);
  await changed.changePassword(A, B, (await changed.status()).revision);
  const authenticB = fs.readFileSync(source); changed.close();
  const archivedConfig = JSON.stringify({ version: 4, configs: { 'core.private_credentials': privateEntry } }) + '\n';
  fs.writeFileSync(join(archive, 'config.json'), archivedConfig, { mode: 0o600 });
  if (!absentConfig) fs.writeFileSync(paths.configFile, JSON.stringify({ version: 4, configs: {
    'core.private_credentials': privateEntry, 'core.models': projectedModels,
  } }) + '\n', { mode: 0o600 });
  const marker = join(paths.root, 'native-profile.v1.json'), pending = join(paths.root, real.VAULT_CONVERSION_FENCE);
  return { base, paths, archive, source, entry, authenticA, authenticB, oldIdentity: prepared.identity,
    marker, pending, keep, archivedConfig,
    get lock() { return lock; },
    converter(recover = false) { return keep(real.openNativeVaultConversion({ paths, lock, recover })); },
    vault() { return keep(new real.NativeVault({ path: paths.vaultFile })); },
    release() { lock?.release(); lock = undefined; },
    discardLostSyntheticLock() {
      // Only after an intentional private root-incarnation test. Never bypass release
      // to recover authority: prove the genuine lock latched loss, then delete fixture
      // DATA only during final scratch cleanup (no later acquisition on this root).
      assert.throws(() => lock.release()); lock = undefined;
    },
    reacquireRecovery() {
      assert.equal(lock, undefined); assert.throws(() => real.claimNativeProfile(paths));
      // TEST ONLY raw factory: ordinary claim remains strict. Actual Owner still validates
      // factory identity, PID/token and canonical private fixed paths; no invented proof.
      lock = real.acquireProfileLock(paths.coreLockDir); return lock;
    },
    async dispose() {
      for (const owner of owners) owner.close(); lock?.release();
      globalThis.fetch = savedFetch;
      for (const key of Object.keys(process.env)) delete process.env[key]; Object.assign(process.env, savedEnv);
      fs.rmSync(base, { recursive: true, force: true });
      assert.equal(networkCalls, 0, 'even swallowed fetch/account attempts are forbidden');
    },
  };
}
export function archiveSnapshot(f) {
  return fs.readdirSync(f.archive).sort().map(name => [name, fs.readFileSync(join(f.archive, name))]);
}
export async function noArchiveWrites(f, work) {
  const writes = [], restores = [];
  const inside = p => typeof p === 'string' && (p === f.archive || p.startsWith(f.archive + '/'));
  restores.push(patch('openSync', original => function(path, flags, ...args) {
    const writing = typeof flags === 'number'
      ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC)) !== 0
      : /[wa+]/.test(flags);
    if (inside(path) && writing) writes.push(['openSync', path]);
    return original.call(this, path, flags, ...args);
  }));
  for (const name of ['writeFileSync', 'unlinkSync', 'renameSync']) restores.push(patch(name, original => function(...args) {
    if (inside(args[0]) || (name === 'renameSync' && inside(args[1]))) writes.push([name, ...args.slice(0, 2)]);
    return original.apply(this, args);
  }));
  try { return await work(); }
  finally {
    for (const restore of restores.reverse()) restore();
    assert.deepEqual(writes, [], 'conversion must not write/rename/unlink archive DATA');
  }
}
export async function recoverNewOwner(f) {
  f.release(); f.reacquireRecovery();
  const recovery = f.converter(true);
  if (fs.existsSync(f.paths.vaultFile)) recovery.finishRecovery(); else await recovery.convert(B, N);
  assert.equal(real.readNativeAdmission(f.paths.root).version, 2);
}
