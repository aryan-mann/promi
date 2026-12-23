// Native 1.5.0 Harness/Tasks/Models/faux provider contracts; no session/runtime/model doubles.
// Only the explicit host authority factory is synthetic. These are NOT Vault integration tests.
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels, createProvider } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage as message, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { pathToFileURL } from 'node:url';
import { setImmediate as hop } from 'node:timers/promises';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';

assert.ok(process.env.PI_DURABLE_NATIVE_PACKAGE, 'explicit patched native 1.5.0 package required');
const dir = resolve(process.env.PI_DURABLE_NATIVE_PACKAGE);
const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
assert.equal(manifest.name, '@earendil-works/pi-durable'); assert.equal(manifest.version, '1.5.0');
// Normal ESM imports above resolve from the actual isolated native package.
const { Harness, MemoryStorage, createRegistry, defineExtension, defineTool, hook,
  GenerationTask, CompactionTask, ToolTask, InboxDoc, LiveDoc, AssistantEntry, CompactionEntry, defineTask } =
  await import(pathToFileURL(join(dir, 'dist/index.js')));
const { openNodeJsonlStorage } = await import(pathToFileURL(join(dir, 'dist/storage/jsonl/node.js')));
const { openNodeSqliteStorage } = await import(pathToFileURL(join(dir, 'dist/storage/sqlite/node.js')));
const openRecoveryStorage = directory => process.env.PI_DURABLE_TEST_STORAGE === 'sqlite'
  ? openNodeSqliteStorage(join(directory, 'session.sqlite')) : openNodeJsonlStorage(directory, ctx);

const gate = () => Promise.withResolvers();
async function until(read, label) {
  for (let i = 0; i < 1000; i++) { const value = await read(); if (value) return value; await hop(); }
  assert.fail(`native progress did not reach ${label}`);
}
function clock() {
  let now = 1000; const timers = new Set();
  return {
    now: () => now,
    setTimer(fn, delay) { const timer = { at: now + Math.max(0, delay), fn }; timers.add(timer); return () => timers.delete(timer); },
    advance(ms) { now += ms; for (const timer of [...timers]) if (timer.at <= now) { timers.delete(timer); timer.fn(); } },
  };
}
function nativeModels(providers) {
  const models = createModels();
  for (const provider of providers) models.setProvider(provider);
  return models;
}
/** Legitimate host-factory test boundary. Its Models instances are actual native collections, never shims/proxies. */
function authority(providers) {
  const owners = [];
  const factory = async input => {
    let current = true, disposed = false;
    const revocation = new AbortController();
    const models = createModels();
    const signal = AbortSignal.any([input.signal, revocation.signal]);
    const record = { input, models, used: 0, disposed: 0, fresh: 0, assertions: 0, onFresh: undefined,
      invalidate(notify = true) { current = false; if (notify) revocation.abort(new Error('synthetic authority revoked')); },
    };
    const assertCurrent = () => {
      record.assertions++;
      assert.ok(current && !disposed, 'original captured grant is no longer current');
      signal.throwIfAborted();
    };
    const operation = { models, signal, assertCurrent,
      async assertFresh() { record.fresh++; assertCurrent(); await record.onFresh?.(); assertCurrent(); },
      dispose() { if (!disposed) { disposed = true; record.disposed++; } },
    };
    // A real native provider/auth resolver over the genuine faux implementation. This is the explicit
    // synthetic auth boundary, NOT a fake Models facade and NOT production Vault/credential integration.
    let captured;
    const use = () => captured ??= (async () => {
      assertCurrent();
      assert.equal(typeof input.beforeUse, 'function');
      await input.beforeUse();
      assertCurrent(); // The original synthetic admission stays pinned across the durable callback await.
      record.used++;
    })();
    for (const provider of providers) models.setProvider(createProvider({
      id: provider.id, models: provider.getModels(),
      auth: { apiKey: { name: 'Synthetic faux authority', resolve: async () => {
        assertCurrent(); await use(); assertCurrent(); return { auth: {} };
      } } },
      api: { stream: provider.stream.bind(provider), streamSimple: provider.streamSimple.bind(provider) },
    }));
    record.operation = operation;
    owners.push(record);
    try {
      if (input.model !== undefined) await use();
      return operation;
    } catch (error) { operation.dispose(); throw error; }
  };
  return { owners, factory, owner(taskId) { return owners.find(o => o.input.taskId === taskId); } };
}
async function fixture(t, { extensions = [], storage = new MemoryStorage(), noFactory = false, settings = {}, fakeClock = clock(), modelOperationLifetimeMs } = {}) {
  const faux = fauxProvider({ provider: 'faux', api: 'faux-contract', models: [{ id: 'primary' }, { id: 'judge' }] });
  const aux = fauxProvider({ provider: 'summary', api: 'faux-summary', models: [{ id: 'summary' }] });
  const providers = [faux.provider, aux.provider];
  const auth = authority(providers), rootModels = nativeModels(providers);
  const registry = createRegistry(); for (const extension of extensions) registry.install(extension);
  const reports = [];
  const options = { models: rootModels, registry, now: fakeClock.now, setTimer: fakeClock.setTimer,
    settings: { compaction: { enabled: false, keepRecentTokens: 1 }, retry: { enabled: true, maxRetries: 2, baseDelayMs: 100 }, ...settings },
    ...(noFactory ? {} : { beginModelOperation: auth.factory }), modelOperationLifetimeMs, onReport: report => reports.push(report),
  };
  const harness = await Harness.open(storage, options, ctx);
  t.after(async () => { await harness.close(ctx); assert.ok(!reports.some(r => r.kind === 'storage_failed')); });
  const ref = { provider: 'faux', modelId: 'primary' };
  const root = await harness.root(ctx, { agent: { model: ref } });
  return { harness, root, storage, faux, aux, auth, rootModels, registry, reports, options, ref, clock: fakeClock };
}
async function entries(f, kind) {
  return (await f.root.entries({ order: 'ascending' }, 1000, undefined, ctx)).items.filter(e => kind === undefined || e.kind === kind);
}
async function seed(root) {
  await root.commit(async tx => {
    for (let i = 0; i < 4; i++) await tx.appendEntry(root.id, { kind: 'test.seed', model: [
      { role: 'user', content: `history ${i}: ` + 'old context '.repeat(50), timestamp: i },
    ] });
  }, ctx);
}
async function runSubmission(f, text = 'input') {
  const submission = await f.root.submit({ type: 'input', content: text }, ctx);
  const settled = submission.wait(ctx);
  settled.catch(() => {}); // Close intentionally rejects a waiter without withdrawing the native work.
  return { submission, settled };
}
async function retryingTask(f, kind) {
  return until(async () => (await f.harness.inspect(ctx)).tasks.map(t => t.record).find(t =>
    t.kind === kind && t.state.status === 'sleeping' && t.state.checkpoint.phase === 'retry'), 'native retry sleep');
}
function abortableResponse(entered, release) {
  return async (_context, options) => {
    entered.resolve();
    await Promise.race([release.promise, new Promise(resolve => {
      if (options.signal.aborted) resolve();
      else options.signal.addEventListener('abort', resolve, { once: true });
    })]);
    return message(options.signal.aborted ? [] : 'answer', { stopReason: options.signal.aborted ? 'aborted' : 'stop' });
  };
}

test('unused native auxiliary owners can sleep beyond the inference budget without cancellation', async t => {
  const Sleeper = defineTask({ name: 'test.empty-model-owner', version: 1, initial: () => ({ phase: 'sleep' }),
    phases: {
      sleep: (_task, runtime, context) => runtime.sleepUntil(runtime.now() + 1000, { phase: 'done' }, context),
      done: (_task, runtime, context) => runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), context),
    },
    abort: (_task, runtime, context) => runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context),
  });
  const f = await fixture(t, { extensions: [defineExtension({ name: 'test.empty-model-owner', tasks: [Sleeper] })], modelOperationLifetimeMs: 20 });
  const id = await f.root.commit(tx => tx.createTask(Sleeper, null, { ownership: { kind: 'conversation' }, background: true }), ctx);
  f.harness.resume();
  await until(async () => (await f.harness.getTask(id, ctx))?.state.status === 'sleeping', 'unused owner sleep');
  const owner = f.auth.owner(id);
  assert.equal(owner.used, 0);
  f.clock.advance(100);
  await hop();
  assert.equal((await f.harness.getTask(id, ctx)).state.status, 'sleeping');
  assert.equal(owner.disposed, 0); owner.operation.assertCurrent();
  f.clock.advance(900);
  assert.equal((await f.harness.waitForTask(id, ctx)).state.outcome.status, 'completed');
  assert.equal(f.faux.state.callCount, 0);
  assert.equal((await f.harness.getTask(id, ctx)).modelOperation.used, false);
});

test('native generation retains one owner and Models across retry/backoff', { timeout: 10000 }, async t => {
  const seen = [];
  const extension = defineExtension({ name: 'retry-observer', hooks: [hook(GenerationTask, {
    beforeRequest: (_request, api) => { seen.push({ id: api.taskId, models: api.models }); },
  })] });
  const f = await fixture(t, { extensions: [extension] });
  f.faux.setResponses([message([], { stopReason: 'error', errorMessage: '503 overloaded' }), message('second attempt')]);
  const { settled } = await runSubmission(f);
  const task = await retryingTask(f, GenerationTask.definition.name);
  const owner = f.auth.owner(task.id);
  assert.equal(owner.disposed, 0); assert.equal(task.state.checkpoint.attempt, 1);
  f.clock.advance(100);
  assert.equal((await settled).status, 'done');
  assert.equal(f.faux.state.callCount, 2);
  assert.equal(f.auth.owners.filter(o => o.input.taskId === task.id).length, 1);
  assert.deepEqual(seen.map(s => s.id), [task.id, task.id]);
  assert.ok(seen.every(s => s.models === owner.models && s.models !== f.rootModels));
  await until(() => owner.disposed === 1, 'owner terminal disposal');
});

test('revoke/reapprove during generation retry cannot renew original grant', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  f.faux.setResponses([message([], { stopReason: 'error', errorMessage: '429 rate limit' }), message('must never be requested')]);
  const { settled } = await runSubmission(f);
  const task = await retryingTask(f, GenerationTask.definition.name);
  f.auth.owner(task.id).invalidate();
  // Reapproval means a *new* factory call could succeed; no original scope is made current again.
  f.clock.advance(100);
  assert.equal((await settled).status, 'unanswered');
  assert.equal(f.faux.state.callCount, 1);
  assert.equal(f.auth.owners.length, 1);
  assert.equal((await entries(f, AssistantEntry.kind)).some(e => JSON.stringify(e).includes('must never')), false);
  await until(() => f.auth.owner(task.id).disposed === 1, 'revoked disposal');
});

test('compaction retains original owner through retry and actual direct publication', { timeout: 10000 }, async t => {
  const f = await fixture(t); await seed(f.root);
  f.faux.setResponses([message([], { stopReason: 'error', errorMessage: '503 overloaded' }), message('summary retained owner')]);
  const id = await f.root.compact(undefined, ctx);
  await retryingTask(f, CompactionTask.definition.name);
  const owner = f.auth.owner(id); assert.equal(owner.disposed, 0);
  f.clock.advance(100);
  const task = await f.harness.waitForTask(id, ctx);
  assert.equal(task.state.outcome.status, 'completed');
  const submission = await f.harness.submission(task.state.outcome.result.submissionId, ctx);
  assert.equal((await submission.wait(ctx)).status, 'done');
  assert.equal(f.auth.owners.filter(o => o.input.taskId === id).length, 1);
  assert.equal((await entries(f, CompactionEntry.kind)).length, 1);
  await until(() => owner.disposed === 1, 'compaction disposal');
});

test('beforeRequest awaited hook revocation denies result, without root Models fallback', { timeout: 10000 }, async t => {
  const entered = gate(), release = gate(); let apiSeen;
  const extension = defineExtension({ name: 'await-before-request', hooks: [hook(GenerationTask, {
    beforeRequest: async (_request, api) => { apiSeen = api; entered.resolve(); await release.promise; },
  })] });
  const f = await fixture(t, { extensions: [extension] });
  f.faux.setResponses([message('forbidden')]);
  const { settled } = await runSubmission(f);
  await entered.promise;
  const owner = f.auth.owner(apiSeen.taskId);
  assert.equal(apiSeen.models, owner.models);
  owner.invalidate(false); release.resolve();
  assert.equal((await settled).status, 'unanswered');
  assert.equal(f.faux.state.callCount, 0);
  assert.equal((await entries(f, AssistantEntry.kind)).length, 0);
});

test('configured compaction hook uses same owner for auxiliary provider; later awaited hook cannot publish stale summary', { timeout: 10000 }, async t => {
  const entered = gate(), release = gate(); let hookModels, id;
  // Native composition skips a later beforeCompact handler once a decision exists. The actual configured
  // handler therefore waits after auxiliary inference; no replacement/fake dispatcher is used in this test.
  const hooked = defineExtension({ name: 'configured-summary', hooks: [hook(CompactionTask, {
    beforeCompact: async (_input, api, context) => {
      id = api.taskId; hookModels = api.models;
      const result = await api.models.completeSimple(api.models.getModel('summary', 'summary'),
        { messages: [] }, { signal: context.abortSignal });
      entered.resolve(); await release.promise;
      return { summary: result.content.filter(c => c.type === 'text').map(c => c.text).join('') };
    },
  })] });
  const later = defineExtension({ name: 'later-hook', hooks: [hook(CompactionTask, { beforeCompact() {} })] });
  const f = await fixture(t, { extensions: [hooked, later] }); await seed(f.root);
  f.aux.setResponses([message('private auxiliary summary')]);
  const taskId = await f.root.compact(undefined, ctx);
  await entered.promise;
  assert.equal(id, taskId); assert.equal(hookModels, f.auth.owner(id).models);
  assert.equal(f.aux.state.callCount, 1);
  f.auth.owner(id).invalidate(false); release.resolve();
  assert.notEqual((await f.harness.waitForTask(id, ctx)).state.outcome.status, 'completed');
  assert.equal((await entries(f, CompactionEntry.kind)).length, 0);
});

test('concurrent native generations get independent actual task-owned Models', { timeout: 10000 }, async t => {
  const waits = new Map();
  const extension = defineExtension({ name: 'parallel', hooks: [hook(GenerationTask, {
    beforeRequest: async (_request, api) => {
      const release = gate(); waits.set(api.conversationId, { release, api }); await release.promise;
    },
  })] });
  const f = await fixture(t, { extensions: [extension] });
  const other = await f.harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { model: f.ref } }, ctx);
  f.faux.setResponses([message('second conversation survives')]);
  const a = await f.root.submit({ type: 'input', content: 'one' }, ctx);
  const b = await other.submit({ type: 'input', content: 'two' }, ctx);
  await until(() => waits.size === 2, 'two concurrent beforeRequest hooks');
  const one = waits.get(f.root.id), two = waits.get(other.id);
  assert.notEqual(one.api.taskId, two.api.taskId);
  assert.notEqual(one.api.models, two.api.models);
  f.auth.owner(one.api.taskId).invalidate(false);
  one.release.resolve(); two.release.resolve();
  assert.equal((await a.wait(ctx)).status, 'unanswered');
  assert.equal((await b.wait(ctx)).status, 'done');
  assert.equal(f.auth.owners.length, 2);
});

for (const signalRevocation of [true, false]) {
  test(`busy compaction summary retains owner until placement; invalid queued summary rejected (signal=${signalRevocation})`, { timeout: 10000 }, async t => {
    const f = await fixture(t); await seed(f.root);
    const entered = gate(), release = gate();
    f.faux.setResponses([abortableResponse(entered, release), message('queued private summary')]);
    const { settled } = await runSubmission(f); await entered.promise;
    const id = await f.root.compact(undefined, ctx);
    const task = await f.harness.waitForTask(id, ctx);
    assert.equal(task.state.outcome.status, 'completed');
    const owner = f.auth.owner(id);
    assert.equal(owner.disposed, 0, 'task completion is not delayed publication acceptance');
    const submission = await f.harness.submission(task.state.outcome.result.submissionId, ctx);
    assert.equal((await submission.status(ctx)).status, 'queued');
    const inbox = await f.harness.snapshot(InboxDoc, f.root.id, ctx);
    assert.equal(inbox.items.find(i => i.id === submission.id).modelOperation, id);
    owner.invalidate(signalRevocation);
    if (signalRevocation) assert.equal((await submission.wait(ctx)).status, 'unanswered');
    release.resolve();
    assert.equal((await settled).status, 'done', 'an already-invalid queued summary need not strand unrelated input');
    assert.equal((await submission.wait(ctx)).status, 'unanswered');
    assert.equal((await entries(f, CompactionEntry.kind)).length, 0);
    await until(() => owner.disposed === 1, 'pending-owner release');
  });
}

test('ToolTask beforeTool permission Models and ToolExecutionApi Models are the SAME owner; tool begins with model omitted', { timeout: 10000 }, async t => {
  let f, hookId, hookModels, executeModels;
  const tool = defineTool({ name: 'owned-tool', description: 'Test auxiliary model permission',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async (_args, api) => { executeModels = api.models; assert.equal(api.taskId, hookId); return { output: [{ type: 'text', text: 'native tool result' }] }; },
  });
  const extension = defineExtension({ name: 'owned-tool', tools: [tool], hooks: [hook(ToolTask, {
    beforeTool: async (_call, api) => {
      hookId = api.taskId; hookModels = api.models;
      const owner = f.auth.owner(api.taskId);
      assert.equal(owner.input.purpose, 'tool'); assert.ok(!('model' in owner.input));
      assert.equal(api.models, owner.models);
      await api.models.completeSimple(api.models.getModel('faux', 'judge'), { messages: [] });
    },
  })] });
  f = await fixture(t, { extensions: [extension] });
  f.faux.setResponses([message(fauxToolCall('owned-tool', {}, { id: 'call-owned' }), { stopReason: 'toolUse' }), message('allow'), message('final')]);
  const { settled } = await runSubmission(f);
  assert.equal((await settled).status, 'done');
  assert.equal(executeModels, hookModels); assert.notEqual(hookModels, f.rootModels);
  assert.equal(f.auth.owners.filter(o => o.input.taskId === hookId).length, 1);
  const toolRecord = await f.harness.getTask(hookId, ctx);
  assert.equal(toolRecord.kind, ToolTask.definition.name);
  assert.equal(toolRecord.state.outcome.status, 'completed');
  assert.equal(f.faux.state.callCount, 3);
});

test('model-dependent final tool result is fenced after awaited afterTool hook; revoked cleanup still settles', { timeout: 10000 }, async t => {
  let toolId; const entered = gate(), release = gate();
  const tool = defineTool({ name: 'fenced-tool', description: 'Fence final output', parameters: { type: 'object', properties: {} },
    execute: async (_args, api) => { toolId = api.taskId; return { output: [{ type: 'text', text: 'UNACCEPTED_TOOL_RESULT' }] }; },
  });
  const extension = defineExtension({ name: 'fenced-tool', tools: [tool], hooks: [hook(ToolTask, {
    afterTool: async (_call, result) => { entered.resolve(); await release.promise; return result; },
  })] });
  const f = await fixture(t, { extensions: [extension] });
  f.faux.setResponses([message(fauxToolCall('fenced-tool', {}, { id: 'call-fenced' }), { stopReason: 'toolUse' }), message('failure acknowledged')]);
  const { settled } = await runSubmission(f); await entered.promise;
  f.auth.owner(toolId).invalidate(false); release.resolve();
  await settled; await f.harness.waitForIdle(ctx);
  const task = await f.harness.getTask(toolId, ctx);
  assert.equal(task.state.outcome.status, 'faulted');
  assert.ok(!(await entries(f)).some(e => JSON.stringify(e).includes('UNACCEPTED_TOOL_RESULT')));
  await until(() => f.auth.owner(toolId).disposed === 1, 'failed tool cleanup owner disposal');
});

test('operation timeout bounds native retry sleep and does not create a replacement owner', { timeout: 10000 }, async t => {
  const f = await fixture(t, { settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 600000 } } });
  f.faux.setResponses([message([], { stopReason: 'error', errorMessage: '503 overloaded' }), message('must not retry')]);
  const { settled } = await runSubmission(f);
  const task = await retryingTask(f, GenerationTask.definition.name);
  f.clock.advance(300000);
  assert.equal((await settled).status, 'unanswered');
  assert.equal(f.faux.state.callCount, 1); assert.equal(f.auth.owners.length, 1);
  await until(() => f.auth.owner(task.id).disposed === 1, 'timeout disposal');
});

for (const reopenFactory of [true, false]) {
  test(`close/reopen cannot publish guarded pending summary or renew interrupted owner (factory=${reopenFactory})`, { timeout: 10000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'durable-owner-contract-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const f = await fixture(t, { storage: await openRecoveryStorage(directory) }); await seed(f.root);
    const entered = gate(), release = gate();
    f.faux.setResponses([abortableResponse(entered, release), message('pending-before-close')]);
    const { submission } = await runSubmission(f); await entered.promise;
    const id = await f.root.compact(undefined, ctx);
    const compaction = await f.harness.waitForTask(id, ctx);
    const queuedId = compaction.state.outcome.result.submissionId;
    assert.equal((await (await f.harness.submission(queuedId, ctx)).status(ctx)).status, 'queued');
    await f.harness.close(ctx);
    assert.ok(f.auth.owners.every(owner => owner.disposed === 1));
    const countBefore = f.auth.owners.length;
    const options = { ...f.options, ...(reopenFactory ? {} : { beginModelOperation: undefined }) };
    const reopened = await Harness.open(await openRecoveryStorage(directory), options, ctx);
    t.after(() => reopened.close(ctx));
    const queue = await reopened.submission(queuedId, ctx);
    assert.equal((await queue.status(ctx)).status, 'unanswered');
    assert.equal((await queue.status(ctx)).reason, 'model_owner_lost');
    reopened.resume(); await reopened.waitForIdle(ctx);
    assert.equal(f.auth.owners.length, countBefore, 'lost model owners cannot call factory again');
    assert.equal((await (await reopened.submission(submission.id, ctx)).status(ctx)).status, 'unanswered');
    const root = await reopened.root(ctx);
    assert.equal((await root.entries({ order: 'ascending' }, 1000, undefined, ctx)).items.filter(e => e.kind === CompactionEntry.kind).length, 0);
    f.faux.setResponses([message('fresh next request')]);
    assert.equal((await (await root.submit({ type: 'input', content: 'fresh human retry' }, ctx)).wait(ctx)).status, 'done');
    assert.equal(f.auth.owners.length, countBefore + (reopenFactory ? 1 : 0));
  });
}

test('enabling factory rejects preexisting unmarked interrupted generation; no-factory native retry is otherwise unchanged', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'durable-unmarked-contract-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const f = await fixture(t, { storage: await openRecoveryStorage(directory), noFactory: true });
  f.faux.setResponses([message([], { stopReason: 'error', errorMessage: '503 overloaded' }), message('legacy second attempt')]);
  const first = await runSubmission(f);
  await retryingTask(f, GenerationTask.definition.name); f.clock.advance(100);
  assert.equal((await first.settled).status, 'done'); assert.equal(f.auth.owners.length, 0);
  const entered = gate(), release = gate(); f.faux.setResponses([abortableResponse(entered, release)]);
  const interrupted = await runSubmission(f); await entered.promise;
  await f.harness.close(ctx);
  const reopened = await Harness.open(await openRecoveryStorage(directory), { ...f.options, beginModelOperation: f.auth.factory }, ctx);
  t.after(() => reopened.close(ctx));
  reopened.resume(); await reopened.waitForIdle(ctx);
  assert.equal(f.auth.owners.length, 0);
  assert.equal((await (await reopened.submission(interrupted.submission.id, ctx)).status(ctx)).status, 'unanswered');
});

function approvalWait(wait, signal) {
  let abort;
  const cancelled = new Promise((_resolve, reject) => {
    abort = () => reject(signal.reason ?? new Error('approval wait cancelled'));
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  });
  return Promise.race([wait.promise, cancelled]).finally(() => signal.removeEventListener('abort', abort));
}

test('native root and nested pending no-model receipts survive reopen with factory enabled; accepted generation does not renew', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'durable-unused-owner-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // The approval wait is a synthetic host boundary, not the production permission broker. The receipt itself
  // is a genuine durable native TaskRuntime memo, and both leaf calls are genuine native ToolTasks.
  const approvals = new Map(), receipts = new Map(), seen = [], executions = [];
  const leaf = name => defineTool({ name, description: 'Wait for host approval without model authority',
    parameters: { type: 'object', properties: {} },
    execute: async (_args, api) => { executions.push({ name, id: api.taskId }); return { output: [] }; },
  });
  const parent = defineTool({ name: 'parent', description: 'Native replay-safe nested tool caller', replay: 'safe',
    parameters: { type: 'object', properties: {} },
    execute: async (_args, api, context) => {
      await api.executeTool('child-leaf', {}, context, { key: 'approved-child' });
      return { output: [] };
    },
  });
  const extension = defineExtension({ name: 'approval-receipts', tools: [leaf('root-leaf'), leaf('child-leaf'), parent],
    hooks: [hook(ToolTask, { beforeTool: async (call, api, context) => {
      if (call.name === 'parent') return;
      api.models.getModels(); // Catalogue only: must not mark authority used.
      const receipt = await api.memo('test.approval-receipt', { token: randomUUID(), name: call.name }, context);
      const prior = receipts.get(api.taskId);
      if (prior) assert.equal(receipt.token, prior.token, 'reopen must reuse the actual stored receipt');
      receipts.set(api.taskId, receipt); seen.push({ id: api.taskId, token: receipt.token });
      let wait = approvals.get(api.taskId);
      if (!wait) { wait = gate(); approvals.set(api.taskId, wait); }
      await approvalWait(wait, context.abortSignal);
    } })],
  });
  const f = await fixture(t, { storage: await openRecoveryStorage(directory), extensions: [extension] });
  f.faux.setResponses([message([
    fauxToolCall('root-leaf', {}, { id: 'root-approval' }), fauxToolCall('parent', {}, { id: 'parent-approval' }),
  ], { stopReason: 'toolUse' }), message('completed after restored approvals')]);
  const run = await runSubmission(f);
  await until(() => receipts.size === 2, 'root and child native pending receipts');
  const ids = [...receipts.keys()];
  for (const id of ids) {
    assert.deepEqual((await f.harness.getTask(id, ctx)).modelOperation, { used: false });
    assert.equal(f.auth.owner(id).used, 0);
  }
  const originalGeneration = f.auth.owners.find(o => o.input.purpose === 'generation').input.taskId;
  assert.equal((await f.harness.getTask(originalGeneration, ctx)).state.checkpoint.phase, 'tools');
  await f.harness.close(ctx);
  const reopened = await Harness.open(await openRecoveryStorage(directory), f.options, ctx);
  t.after(() => reopened.close(ctx));
  reopened.resume();
  await until(() => ids.every(id => seen.filter(s => s.id === id).length >= 2), 'same native pending receipts after reopen');
  for (const id of ids) {
    assert.deepEqual((await reopened.getTask(id, ctx)).modelOperation, { used: false });
    const owners = f.auth.owners.filter(o => o.input.taskId === id);
    assert.equal(owners.length, 2, 'only an empty proven-unused owner may be recreated');
    assert.ok(owners.every(o => o.used === 0 && !('model' in o.input)));
    approvals.get(id).resolve();
  }
  assert.equal((await (await reopened.submission(run.submission.id, ctx)).wait(ctx)).status, 'done');
  assert.deepEqual(executions.map(e => e.name).sort(), ['child-leaf', 'root-leaf']);
  assert.equal(f.auth.owners.filter(o => o.input.taskId === originalGeneration).length, 1,
    'accepted original tool-calling generation drains without renewing its used grant');
  assert.equal(f.faux.state.callCount, 2);
});

test('used permission-judge tool owner cannot reacquire on reopen, while a fresh next generation is distinct', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'durable-used-owner-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const entered = gate(), approve = gate(); let id, hookCalls = 0, executions = 0;
  const tool = defineTool({ name: 'judged', description: 'Model-dependent permission judge', parameters: { type: 'object', properties: {} },
    execute: async () => { executions++; return { output: [] }; },
  });
  const extension = defineExtension({ name: 'used-judge', tools: [tool], hooks: [hook(ToolTask, {
    beforeTool: async (_call, api, context) => {
      hookCalls++; id = api.taskId;
      await api.models.completeSimple(api.models.getModel('faux', 'judge'), { messages: [] }, { signal: context.abortSignal });
      entered.resolve(); await approvalWait(approve, context.abortSignal);
    },
  })] });
  const f = await fixture(t, { storage: await openRecoveryStorage(directory), extensions: [extension] });
  f.faux.setResponses([message(fauxToolCall('judged', {}, { id: 'judge-call' }), { stopReason: 'toolUse' }), message('judge result'), message('interruption acknowledged')]);
  const run = await runSubmission(f); await entered.promise;
  assert.deepEqual((await f.harness.getTask(id, ctx)).modelOperation, { used: true });
  assert.equal(f.auth.owner(id).used, 1);
  await f.harness.close(ctx);
  const reopened = await Harness.open(await openRecoveryStorage(directory), f.options, ctx);
  t.after(() => reopened.close(ctx));
  reopened.resume(); await reopened.waitForIdle(ctx);
  assert.equal(f.auth.owners.filter(o => o.input.taskId === id).length, 1);
  assert.equal(hookCalls, 1); assert.equal(executions, 0);
  assert.equal((await reopened.getTask(id, ctx)).state.outcome.status, 'aborted');
  assert.equal((await reopened.getTask(id, ctx)).state.outcome.reason, 'model_owner_lost');
  // The accepted pre-crash tool call gets a native interruption result. Its successor generation is a new task,
  // not a retry or renewal of the lost judge owner. Native run/submission settlement is not replaced here.
  const generations = f.auth.owners.filter(o => o.input.purpose === 'generation');
  assert.equal(generations.length, 2); assert.notEqual(generations[0].input.taskId, generations[1].input.taskId);
  assert.equal((await (await reopened.submission(run.submission.id, ctx)).status(ctx)).status, 'done');
  assert.equal(f.faux.state.callCount, 3);
});

test('aborting a queued compaction submission releases its original owner without publishing', { timeout: 10000 }, async t => {
  const f = await fixture(t); await seed(f.root);
  const entered = gate(), release = gate();
  f.faux.setResponses([abortableResponse(entered, release), message('withdrawn summary')]);
  const run = await runSubmission(f); await entered.promise;
  const id = await f.root.compact(undefined, ctx);
  const task = await f.harness.waitForTask(id, ctx);
  const submission = await f.harness.submission(task.state.outcome.result.submissionId, ctx);
  assert.equal(await submission.abort(ctx), 'aborted');
  await until(() => f.auth.owner(id).disposed === 1, 'withdrawn publication owner disposal');
  release.resolve(); assert.equal((await run.settled).status, 'done');
  assert.equal((await entries(f, CompactionEntry.kind)).length, 0);
});

test('superseded summary settles stale and releases the owner rather than guarding cleanup forever', { timeout: 10000 }, async t => {
  const f = await fixture(t); await seed(f.root);
  const entered = gate(), release = gate();
  f.faux.setResponses([abortableResponse(entered, release), message('newer further-cut summary')]);
  const oldId = await f.root.compact(undefined, ctx); await entered.promise;
  await seed(f.root);
  const newId = await f.root.compact(undefined, ctx);
  const newest = await f.harness.waitForTask(newId, ctx);
  assert.equal((await (await f.harness.submission(newest.state.outcome.result.submissionId, ctx)).wait(ctx)).status, 'done');
  release.resolve();
  const old = await f.harness.waitForTask(oldId, ctx);
  const stale = await (await f.harness.submission(old.state.outcome.result.submissionId, ctx)).wait(ctx);
  assert.equal(stale.status, 'unanswered'); assert.equal(stale.reason, 'stale');
  assert.equal((await entries(f, CompactionEntry.kind)).length, 1);
  await until(() => f.auth.owner(oldId).disposed === 1, 'superseded owner disposal');
});

test('beforeUse durable barrier precedes authority capture; admission stays pinned across its awaited storage work', { timeout: 10000 }, async t => {
  const entered = gate(), release = gate();
  class MarkerStorage extends MemoryStorage {
    blocked = false;
    async commit(batches, receive, context) {
      if (!this.blocked && batches.some(batch => batch.some(write => write.type === 'task' && write.value.modelOperation?.used === true))) {
        this.blocked = true; entered.resolve(); await release.promise;
      }
      return super.commit(batches, receive, context);
    }
  }
  const f = await fixture(t, { storage: new MarkerStorage() });
  f.faux.setResponses([message('must not request')]);
  const run = await runSubmission(f); await entered.promise;
  assert.equal(f.auth.owners.length, 1); assert.equal(f.auth.owners[0].used, 0);
  f.auth.owners[0].invalidate(false); release.resolve();
  assert.equal((await run.settled).status, 'unanswered');
  assert.equal(f.faux.state.callCount, 0);
  const task = await f.harness.getTask(f.auth.owners[0].input.taskId, ctx);
  assert.deepEqual(task.modelOperation, { used: true }, 'the accepted conservative marker may persist even though later auth is denied');
  assert.ok(!JSON.stringify(task).includes('beforeUse'), 'private host callbacks must never be serialized');
  assert.equal(f.auth.owners[0].disposed, 1);
});
