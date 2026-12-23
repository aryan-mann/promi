// ALL UNRUN. Run standalone, serially, only after parent finishes normal + fixture builds.
import { test } from 'node:test';
import { fixture, real, assert, fs, join, A, B, N, REF, OLD, NEW, privateEntry, projectedModels, archiveSnapshot, patch, recoverNewOwner, noArchiveWrites } from './native-vault-built-support.mjs';
import { openNativeApplication } from '../dist/native-bootstrap.mjs';
import { context } from '@promi/runtime/native';
const bg = context.BACKGROUND_CONTEXT;
const options = f => ({ paths: f.paths, startPaused: true, scriptedProviders: [] });

// Genuine ordinary open, not pluginless. No scripted provider is installed; actual native
// builtin catalogue metadata remains present but explicitly disabled. Greeting is off; no task is submitted.
async function ordinaryRoundTrip(f) {
  for (let i = 0; i < 2; i++) {
    const app = await openNativeApplication(options(f));
    try {
      assert.ok(app.connection.httpOrigin.startsWith('http://127.0.0.1:'));
      const providers = app.modelSettings.snapshot();
      // snapshot intentionally omits providers with neither models nor a private slot;
      // selected/denied native slot descriptors remain visible even with no provider models.
      assert.ok(providers.some(p => p.id === 'openai' && p.privateCredential), 'Retained selected-slot DATA stays visible');
      assert.ok(providers.every(p => projectedModels.value.providerOverrides[p.id] === false), 'Every visible row retains its explicit disabled override');
      assert.ok(providers.every(p => p.enabled === false && p.configured === false && p.models.length === 0), 'All genuine native providers stay disabled/unconfigured with no available model');
      assert.equal(app.modelSettings.chosenModel(), undefined);
      assert.equal((await app.runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items.length, 0);
      await app.service.listSessions(); // actual service/store, no readiness facsimile
    } finally { await app.close(); }
  }
}
async function refusedBeforeStores(f) {
  const reads = [], writes = [], restores = [];
  const forbidden = new Set([f.paths.configFile, f.paths.databaseFile, f.paths.nativeConversationsFile,
    f.paths.authFile, f.paths.nativeModelsCacheFile, f.paths.settingsFile]);
  for (const name of ['openSync', 'readFileSync', 'writeFileSync']) restores.push(patch(name, original => function(path, ...args) {
    if (typeof path === 'string' && forbidden.has(path)) (name === 'writeFileSync' ? writes : reads).push([name, path]);
    return original.call(this, path, ...args);
  }));
  const absentStores = [f.paths.databaseFile, f.paths.nativeConversationsFile].filter(p => !fs.existsSync(p));
  try {
    await assert.rejects(openNativeApplication(options(f)), /no store was opened|requires explicit migration|incomplete|identity/i);
    assert.deepEqual(reads, []); assert.deepEqual(writes, []);
    for (const path of absentStores) assert.equal(fs.existsSync(path), false);
  } finally { for (const restore of restores.reverse()) restore(); }
}

test('converted v2 really opens/closes/reopens ordinary compiled application; native grants remain ordinary', { timeout: 600000 }, async () => {
  const f = await fixture();
  try {
    const archive = archiveSnapshot(f);
    const result = await noArchiveWrites(f, () => f.converter().convert(B, N));
    assert.notEqual(result.vaultId, real.parseVaultEnvelope(f.authenticB.toString()).vaultId);
    const config = JSON.parse(fs.readFileSync(f.paths.configFile, 'utf8'));
    assert.deepEqual(config.configs['core.private_credentials'], privateEntry);
    assert.deepEqual(config.configs['core.models'], projectedModels); // prerequisite for projected config coexistence
    const v = f.vault();
    await assert.rejects(v.unlockWithIdentity(f.oldIdentity, (await v.status()).epoch), { code: 'INVALID_IDENTITY' });
    await v.unlockWithPassword(N, (await v.status()).epoch);
    assert.deepEqual((await v.list()).entries, [{ ...f.entry, usedBy: [] }]);
    await assert.rejects(v.hardwareCapsule(), { code: 'NOT_FOUND' });
    await assert.rejects(v.acquireBoundUse(OLD, REF), { code: 'UNBOUND' });
    await v.bind(NEW, REF, 0, { expectedEntryId: f.entry.id }); v.close();
    f.release(); await ordinaryRoundTrip(f);
    const reopened = f.vault(); await reopened.unlockWithPassword(N, (await reopened.status()).epoch);
    assert.equal(await reopened.withBoundValue(NEW, REF, async value => value), 'SYNTHETIC-NO-ACCOUNT');
    reopened.close();
    assert.deepEqual(JSON.parse(fs.readFileSync(f.paths.configFile, 'utf8')).configs['core.private_credentials'], privateEntry);
    assert.deepEqual(archiveSnapshot(f), archive);
  } finally { await f.dispose(); }
});

for (const damage of ['source-A', 'source-B', 'missing-primary', 'missing-active-output', 'pending'])
  test(`ordinary compiled admission refuses ${damage} BEFORE private store reads/work`, { timeout: 600000 }, async () => {
    const f = await fixture();
    try {
      await f.converter().convert(B, N); f.release();
      const archive = archiveSnapshot(f);
      if (damage === 'source-A' || damage === 'source-B') fs.writeFileSync(f.paths.vaultFile, damage === 'source-A' ? f.authenticA : f.authenticB);
      if (damage === 'missing-primary') fs.unlinkSync(f.marker);
      if (damage === 'missing-active-output') fs.unlinkSync(f.paths.vaultFile);
      if (damage === 'pending') fs.writeFileSync(f.pending, '{"version":1,"stage":"preparing"}\n', { mode: 0o600 });
      if (damage !== 'missing-primary') assert.equal(JSON.parse(fs.readFileSync(f.marker)).version, 2);
      await refusedBeforeStores(f); assert.deepEqual(archiveSnapshot(f), archive);
    } finally { await f.dispose(); }
  });

test('KNOWN LIMIT: exact canonical v1 primary + authentic old B is a two-file downgrade, not a full-root rollback', { timeout: 600000 }, async () => {
  const f = await fixture();
  try {
    await f.converter().convert(B, N); f.release();
    const archive = archiveSnapshot(f);
    fs.writeFileSync(f.marker, real.NATIVE_V1_IDENTITY);
    fs.writeFileSync(f.paths.vaultFile, f.authenticB);
    assert.equal(real.readNativeAdmission(f.paths.root).version, 1);
    await ordinaryRoundTrip(f); // MUST NOT turn this into an expected denial with an optional sidecar.
    const v = f.vault(); await v.unlockWithPassword(B, (await v.status()).epoch);
    assert.equal(await v.withBoundValue(OLD, REF, async x => x), 'SYNTHETIC-NO-ACCOUNT');
    assert.deepEqual(archiveSnapshot(f), archive);
  } finally { await f.dispose(); }
});

for (const seam of ['before-vault', 'after-vault', 'after-marker'])
  test(`fresh actual lock/Owner recovery after ${seam}; ordinary pending admission remains denied`, { timeout: 600000 }, async () => {
    const f = await fixture();
    try {
      const archive = archiveSnapshot(f); let hit = false;
      const restore = patch('renameSync', original => (from, to) => {
        if (!hit && to === (seam === 'after-marker' ? f.marker : f.paths.vaultFile)) {
          hit = true; if (seam !== 'before-vault') original(from, to); throw Error('synthetic interruption');
        }
        return original(from, to);
      });
      try { await assert.rejects(f.converter().convert(B, N)); } finally { restore(); }
      assert.equal(hit, true); assert.equal(fs.existsSync(f.pending), true);
      f.release(); await refusedBeforeStores(f);
      f.reacquireRecovery(); const c = f.converter(true);
      if (seam === 'before-vault') await c.convert(B, N); else c.finishRecovery();
      f.release(); await ordinaryRoundTrip(f);
      assert.deepEqual(archiveSnapshot(f), archive);
    } finally { await f.dispose(); }
  });

// Existing 12-boundary retained-config source matrix is NOT replaced. Absent config
// adds a real Owner.write(config) file fsync + directory fsync: fourteen boundaries.
for (let boundary = 1; boundary <= 14; boundary++)
  test(`absent config: real write/fsync fault ${boundary}/14, new-lock recovery`, { timeout: 600000 }, async () => {
    const f = await fixture({ absentConfig: true });
    try {
      const archive = archiveSnapshot(f); let calls = 0;
      const restore = patch('fsyncSync', original => fd => {
        if (++calls === boundary) throw Error('synthetic fsync fault'); return original(fd);
      });
      try { await assert.rejects(f.converter().convert(B, N)); } finally { restore(); }
      assert.equal(calls >= boundary, true, 'fault boundary must actually be reached');
      if (fs.existsSync(f.pending)) await recoverNewOwner(f);
      else assert.equal(real.readNativeAdmission(f.paths.root).version, 2);
      assert.equal(fs.readFileSync(f.paths.configFile, 'utf8'), f.archivedConfig);
      const v = f.vault(); await v.unlockWithPassword(N, (await v.status()).epoch);
      assert.deepEqual((await v.list()).entries, [{ ...f.entry, usedBy: [] }]);
      assert.deepEqual(archiveSnapshot(f), archive);
    } finally { await f.dispose(); }
  });
