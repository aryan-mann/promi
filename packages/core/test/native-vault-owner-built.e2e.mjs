// ALL UNRUN. Separate standalone serial test file; actual compiled factories only.
import { test } from 'node:test';
import { fixture, real, assert, fs, join, A, B, N, REF, NEW, privateEntry, archiveSnapshot, noArchiveWrites } from './native-vault-built-support.mjs';

test('absent config positive really installs exact private entry via real writer; new v1 setup/grants unchanged', { timeout: 600000 }, async () => {
  const f = await fixture({ absentConfig: true });
  try {
    const archive = archiveSnapshot(f);
    await f.converter().convert(B, N);
    assert.equal(fs.readFileSync(f.paths.configFile, 'utf8'), f.archivedConfig);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.paths.configFile, 'utf8')).configs['core.private_credentials'], privateEntry);
    assert.deepEqual(archiveSnapshot(f), archive);
    // A separate ordinary fresh native v1 root is not forced into v2/conversion.
    const fresh = real.createAppPaths({ env: { PROMI_PROFILE_HOME: join(f.base, 'fresh-v1'), PROMI_SHARED_AGENTS_DIR: join(f.base, 'fresh-v1', 'owned-agents') } });
    assert.equal(fresh.root, join(f.base, 'fresh-v1')); assert.notEqual(fresh.root, f.paths.root);
    const lock = real.claimNativeProfile(fresh);
    const v = f.keep(new real.NativeVault({ path: fresh.vaultFile }));
    try {
      await v.setup(A);
      const entry = await v.create({ key: 'fixture.api_key', value: 'SYNTHETIC-FRESH', expectedRevision: 0 });
      await v.bind(NEW, REF, 1, { expectedEntryId: entry.id });
      v.close();
      const restarted = f.keep(new real.NativeVault({ path: fresh.vaultFile }));
      await restarted.unlockWithPassword(A, (await restarted.status()).epoch);
      assert.equal(await restarted.withBoundValue(NEW, REF, async x => x), 'SYNTHETIC-FRESH');
      assert.equal(real.readNativeAdmission(fresh.root).version, 1);
      restarted.close();
    } finally { v.close(); lock.release(); }
  } finally { await f.dispose(); }
});

test('foreign actual claims and released genuine locks cannot authorize recovery', { timeout: 600000 }, async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.converter().convert('synthetic-wrong', N));
    const stale = f.lock; f.release();
    assert.throws(() => real.claimNativeProfile(f.paths)); // pending stays ordinary denial
    const foreignDir = join(f.base, 'foreign-lock');
    const foreign = real.acquireProfileLock(foreignDir);
    try {
      assert.throws(() => real.openNativeVaultConversion({ paths: f.paths, lock: foreign, recover: true }));
      assert.equal(fs.existsSync(join(foreignDir, 'owner.json')), true);
    } finally { foreign.release(); }
    f.reacquireRecovery();
    assert.throws(() => real.acquireProfileLock(f.paths.coreLockDir)); // real contention, never delete foreign owner
    assert.throws(() => real.openNativeVaultConversion({ paths: f.paths, lock: stale, recover: true }));
    // No forged owner.json, proof, PID, liveness or method. Different real factory token.
    await f.converter(true).convert(B, N);
    assert.equal(real.readNativeAdmission(f.paths.root).version, 2);
  } finally { await f.dispose(); }
});

for (const target of ['root', 'archive'])
  test(`in-flight actual Owner rejects ${target} directory replacement without archive writes`, { timeout: 600000 }, async () => {
    const f = await fixture();
    const path = target === 'root' ? f.paths.root : f.archive;
    const saved = path + '.synthetic-original'; let moved = false;
    try {
      const archive = archiveSnapshot(f), c = f.converter();
      fs.renameSync(path, saved); moved = true;
      // Non-symlink, private directory replacement, not just byte mutation. Root
      // replacement also copies the real lock bytes but confers no factory ownership.
      fs.cpSync(saved, path, { recursive: true }); fs.chmodSync(path, 0o700);
      await noArchiveWrites(f, () => assert.rejects(c.convert(B, N)));
      assert.equal(fs.existsSync(f.pending), false);
      assert.equal(fs.existsSync(f.paths.vaultFile), false);
      assert.deepEqual(archiveSnapshot(f), archive);
      fs.rmSync(path, { recursive: true }); fs.renameSync(saved, path); moved = false;
      assert.deepEqual(archiveSnapshot(f), archive);
      if (target === 'root') f.discardLostSyntheticLock();
    } finally {
      if (moved) { fs.rmSync(path, { recursive: true, force: true }); fs.renameSync(saved, path); }
      await f.dispose();
    }
  });

for (const old of ['A', 'B'])
  test(`fresh recovery Owner refuses authentic old ${old} active output under a sealed receipt`, { timeout: 600000 }, async () => {
    const f = await fixture();
    try {
      const archive = archiveSnapshot(f);
      // Narrow real publication interruption; perform rename, then throw.
      const { patch } = await import('./native-vault-built-support.mjs');
      let hit = false;
      const restore = patch('renameSync', original => (from, to) => {
        original(from, to);
        if (!hit && to === f.paths.vaultFile) { hit = true; throw Error('synthetic interruption'); }
      });
      try { await assert.rejects(f.converter().convert(B, N)); } finally { restore(); }
      assert.equal(hit, true); f.release(); f.reacquireRecovery();
      fs.writeFileSync(f.paths.vaultFile, old === 'A' ? f.authenticA : f.authenticB);
      const recovery = f.converter(true);
      assert.throws(() => recovery.finishRecovery());
      assert.equal(fs.existsSync(f.pending), true);
      assert.throws(() => real.claimNativeProfile(f.paths));
      assert.deepEqual(archiveSnapshot(f), archive);
    } finally { await f.dispose(); }
  });
