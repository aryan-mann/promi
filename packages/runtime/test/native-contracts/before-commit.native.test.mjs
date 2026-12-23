// Native contract tests, UNRUN. No model/auth/Vault integration is claimed.
// Run against an applied dist patch, without --conditions=source:
// PI_DURABLE_NATIVE_PACKAGE=/absolute/path/to/pi-durable/package node --test test/before-commit.native.test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

assert.ok(process.env.PI_DURABLE_NATIVE_PACKAGE, 'explicit patched native 1.5.0 package directory required');
const packageDir = resolve(process.env.PI_DURABLE_NATIVE_PACKAGE);
const manifest = JSON.parse(await readFile(resolve(packageDir, 'package.json'), 'utf8'));
assert.equal(manifest.name, '@earendil-works/pi-durable');
assert.equal(manifest.version, '1.5.0');
// Located inside the isolated native package so normal ESM dependency resolution
// uses its real dependency boundary; require.resolve cannot resolve import-only exports.
const { createSession, defineDoc, MemoryStorage, Harness, createRegistry, defineTask, defineExtension } =
  await import(pathToFileURL(resolve(packageDir, 'dist/index.js')));

const gate = () => Promise.withResolvers();
const denied = new Error('synthetic captured authority revoked');
function owner() {
  let revoked = false;
  let calls = 0;
  return {
    revoke() { revoked = true; },
    assertCurrent() { calls++; if (revoked) throw denied; },
    get calls() { return calls; },
  };
}
function counter(checkpointWhen = () => false) {
  return defineDoc({ kind: 'test.guard.counter', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
    initial: () => ({ n: 0 }), checkpointWhen });
}
async function fixture(t, storage = new MemoryStorage(), doc = counter()) {
  const session = createSession(storage);
  t.after(() => session.close(context));
  const conversation = await session.commit(async tx => {
    const c = await tx.createConversation({ ownership: { kind: 'ownerless' } });
    await tx.doc(doc, c.id);
    return c;
  }, context);
  return { session, storage, id: conversation.id, doc };
}
async function count(session, doc, id) { return (await session.snapshot(doc, id, context)).n; }

test('guard runs after awaited callback and rolls back entries and documents, not Session', async t => {
  const { session, storage, id, doc } = await fixture(t);
  const scope = owner(), entered = gate(), release = gate();
  const publications = [];
  session.observeCommits({ advance: p => publications.push(p), end() {} });
  const pending = session.commit(async tx => {
    (await tx.doc(doc, id)).n = 1;
    await tx.appendEntry(id, { kind: 'test.denied', data: 'must not publish' });
    entered.resolve();
    await release.promise;
  }, context, { beforeCommit: () => scope.assertCurrent() });
  const rejected = assert.rejects(pending, e => e === denied);
  await entered.promise;
  assert.equal(scope.calls, 0);
  scope.revoke(); release.resolve();
  await rejected;
  assert.equal(scope.calls, 1);
  assert.equal(await count(session, doc, id), 0);
  assert.equal((await storage.scanEntries({ conversationId: id }, 100, undefined, context)).items.length, 0);
  assert.equal(publications.length, 0);
  await session.commit(async tx => { (await tx.doc(doc, id)).n = 2; }, context);
  assert.equal(await count(session, doc, id), 2);
});

test('serialization/checkpoint predicate runs before final guard', async t => {
  const scope = owner();
  let armed = false;
  const doc = counter(() => { if (armed) scope.revoke(); return true; });
  const { session, id } = await fixture(t, new MemoryStorage(), doc);
  armed = true;
  await assert.rejects(session.commit(async tx => { (await tx.doc(doc, id)).n = 1; }, context,
    { beforeCommit: () => scope.assertCurrent() }), e => e === denied);
  assert.equal(await count(session, doc, id), 0);
});

class BlockingStorage extends MemoryStorage {
  nextCommit;
  async commit(...args) {
    const block = this.nextCommit;
    this.nextCommit = undefined;
    if (block) { block.entered.resolve(); await block.release.promise; }
    return super.commit(...args);
  }
}
function blockNext(storage) {
  const block = { entered: gate(), release: gate() };
  storage.nextCommit = block;
  return block;
}

test('guarded commit waits behind predecessor; revocation while waiting denies it', async t => {
  const storage = new BlockingStorage();
  const { session, id, doc } = await fixture(t, storage);
  const block = blockNext(storage), scope = owner();
  const prior = session.commit(async tx => { (await tx.doc(doc, id)).n = 1; }, context);
  await block.entered.promise;
  const pending = session.commit(async tx => { (await tx.doc(doc, id)).n = 2; }, context,
    { beforeCommit: () => scope.assertCurrent() });
  const rejected = assert.rejects(pending, e => e === denied);
  scope.revoke(); block.release.resolve();
  await prior; await rejected;
  assert.equal(await count(session, doc, id), 1);
});

test('rejected guarded commit preserves and stores earlier deferred operations', async t => {
  const { session, storage, id, doc } = await fixture(t);
  await session.commit(async tx => { (await tx.doc(doc, id)).n = 7; }, context,
    { persistence: { kind: 'deferred', withinMs: Infinity } });
  const scope = owner(); scope.revoke();
  await assert.rejects(session.commit(async tx => { (await tx.doc(doc, id)).n = 9; }, context,
    { beforeCommit: () => scope.assertCurrent() }), e => e === denied);
  assert.equal(await count(session, doc, id), 7);
  const record = await storage.findDocument({ kind: doc.definition.kind, scope: { kind: 'conversation', conversationId: id } }, 'current', context);
  assert.equal((await storage.document(record.id, 'current', context)).value.n, 7);
});

test('guarded deferred request is immediate; no-factory/no-guard deferral stays native', async t => {
  const { session, storage, id, doc } = await fixture(t);
  const scope = owner();
  await session.commit(async tx => { (await tx.doc(doc, id)).n = 3; }, context,
    { beforeCommit: () => scope.assertCurrent(), persistence: { kind: 'deferred', withinMs: Infinity } });
  const record = await storage.findDocument({ kind: doc.definition.kind, scope: { kind: 'conversation', conversationId: id } }, 'current', context);
  assert.equal((await storage.document(record.id, 'current', context)).value.n, 3);
  await session.commit(async tx => { (await tx.doc(doc, id)).n = 4; }, context,
    { persistence: { kind: 'deferred', withinMs: Infinity } });
  assert.equal(await count(session, doc, id), 4);
  assert.equal((await storage.document(record.id, 'current', context)).value.n, 3);
});

test('already accepted batch can persist after revocation; guard is not reevaluated at receipt', async t => {
  const storage = new BlockingStorage();
  const { session, id, doc } = await fixture(t, storage);
  const block = blockNext(storage), scope = owner();
  const pending = session.commit(async tx => { (await tx.doc(doc, id)).n = 5; }, context,
    { beforeCommit: () => scope.assertCurrent() });
  await block.entered.promise; // Actual native writer already accepted this batch.
  assert.equal(scope.calls, 1);
  scope.revoke(); block.release.resolve();
  await pending;
  assert.equal(scope.calls, 1);
  assert.equal(await count(session, doc, id), 5);
});

test('empty transaction skips guard; asynchronous guard is rejected without poisoning Session', async t => {
  const { session, id, doc } = await fixture(t);
  await session.commit(() => undefined, context, { beforeCommit: () => { throw denied; } });
  await assert.rejects(session.commit(async tx => { (await tx.doc(doc, id)).n = 1; }, context,
    { beforeCommit: async () => { throw denied; } }), /must be synchronous/);
  assert.equal(await count(session, doc, id), 0);
  await session.commit(async tx => { (await tx.doc(doc, id)).n = 2; }, context);
  assert.equal(await count(session, doc, id), 2);
});

test('concurrent native tasks have independent explicit guards; denied task faults and cleanup settles', async t => {
  const scopes = [owner(), owner()]; scopes[0].revoke();
  const reports = [];
  const Task = defineTask({ name: 'test.guarded-task', version: 1, initial: () => ({ phase: 'write' }),
    phases: { write: async (task, runtime, ctx) => {
      await runtime.commit(async tx => {
        await tx.appendEntry(runtime.conversationId, { kind: 'test.task-result', data: task.input });
        return { status: 'terminal', outcome: { status: 'completed', result: null } };
      }, ctx, { beforeCommit: () => scopes[task.input].assertCurrent() });
    } },
    abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx),
  });
  const registry = createRegistry();
  registry.install(defineExtension({ name: 'test.guards', tasks: [Task] }));
  const storage = new MemoryStorage();
  const harness = await Harness.open(storage, { registry, models: createModels(), onReport: r => reports.push(r) }, context);
  t.after(() => harness.close(context));
  const root = await harness.root(context);
  const ids = await harness.commit(async tx => {
    const ids = [];
    for (const input of [0, 1]) ids.push(await tx.createTask(Task, input, { ownership: { kind: 'conversation' }, conversationId: root.id }));
    return ids;
  }, context);
  harness.resume();
  const records = await Promise.all(ids.map(id => harness.waitForTask(id, context)));
  assert.equal(records[0].state.outcome.status, 'faulted');
  assert.equal(records[1].state.outcome.status, 'completed');
  const entries = (await storage.scanEntries({ conversationId: root.id }, 100, undefined, context)).items;
  assert.deepEqual(entries.filter(e => e.kind === 'test.task-result').map(e => e.data), [1]);
  assert.ok(!reports.some(r => r.kind === 'storage_failed'));
  await root.commit(tx => tx.appendEntry(root.id, { kind: 'test.still-usable' }), context);
});
