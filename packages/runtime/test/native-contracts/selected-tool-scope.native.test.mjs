// SDK BOUNDARY UNIT CONTRACTS ONLY, NOT full ScheduleProduct/SessionStore/service rewind acceptance.
// Real Harness + SQLite + ToolTask + AgentDoc + NodeExecutionEnv + QuickJS. No fake Agent/session/Models/registry.
// Worker supplied unrun fixtures; parent runs against the actual installed maintained patch.
// Model-authority callbacks below are explicitly synthetic boundary fixtures (zero requests),
// NOT the production NativeModels/Vault owner; Core's real-authority suites cover that composition.
import assert from 'node:assert/strict';
import { selectedScopeDenialContracts } from './selected-tool-scope-denials.fragment.mjs';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { CodemodeSandbox } from '@earendil-works/pi-codemode';
const dir = resolve(process.env.PI_DURABLE_NATIVE_PACKAGE ?? (() => { throw new Error('Explicit patched native package required'); })());
const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
assert.equal(manifest.name, '@earendil-works/pi-durable'); assert.equal(manifest.version, '1.5.0');
const native = path => import(pathToFileURL(join(dir, 'dist', path)));
const { Harness, createRegistry, defineExtension, defineTool, defineTask, defineDoc, hook, configure, ToolTask, AssistantEntry } = await native('index.js');
const { NestedCallDoc } = await native('harness/tool.js');
const { NodeExecutionEnv } = await native('env/node.js');
const { openNodeSqliteStorage } = await native('storage/sqlite/node.js');
const { createReadTool } = await native('tools/read.js');
const { createCodemodeTool, createCodemodeCheckTool } = await native('codemode/codemode.js');
const gate = () => Promise.withResolvers();

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'native-selected-scope-'));
  const oldCwd = join(directory, 'old'), newCwd = join(directory, 'new');
  await mkdir(oldCwd); await mkdir(newCwd);
  await writeFile(join(oldCwd, 'marker.txt'), 'ARCHIVED-MARKER');
  await writeFile(join(newCwd, 'marker.txt'), 'SELECTED-MARKER');
  const rootModels = createModels(); // No providers, model requests, credentials or network.
  const taskModels = new Map(), observations = [], reports = [], results = new Map(), envIds = [];
  let harness, storage, selected, old, liveSelected, sourceCurrent = true, boundaryEnabled = true;
  let triggerArmed = false, authorize = async () => {};
  const deadline = Date.now() + 55000;
  const Receipt = defineDoc({ kind: 'test.selected.receipt', version: 1, scope: 'session', initial: () => ({}), checkpointWhen: () => false });
  const Trigger = defineDoc({ kind: 'test.selected.serialization', version: 1, scope: 'session', initial: () => ({ n: 0 }),
    checkpointWhen() { if (triggerArmed) { triggerArmed = false; sourceCurrent = false; } return true; } });
  // A real scheduler-owned driver holds the NestedCallDoc open until its actual ToolTask settles.
  const Driver = defineTask({ name: 'test.selected.driver', version: 1, initial: () => ({ phase: 'start' }), phases: {
    start: async (task, runtime, context) => runtime.commit(async tx => {
      const restricted = task.input.restricted !== false;
      const call = { type: 'toolCall', id: 'fixture/root', name: task.input.name, arguments: task.input.args };
      let input;
      if (!restricted && task.input.name === 'codemode') {
        // A real model-issued ToolTask input, but no model request/network: fixture appends the assistant intent.
        const entry = await tx.appendEntry(AssistantEntry, runtime.conversationId, { model: [{ role: 'assistant', content: [call],
          api: 'fixture', provider: 'fixture', model: 'fixture', stopReason: 'toolUse', timestamp: Date.now(),
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }] });
        input = { kind: 'model', assistant: entry.id, callId: call.id };
      } else input = { kind: 'nested', parent: runtime.taskId, parentCallId: 'fixture', key: 'root', call,
        ...(restricted ? { restricted: 1, progress: false } : {}) };
      const child = await tx.createTask(ToolTask, input, { ownership: { kind: 'task', taskId: runtime.taskId } });
      if (input.kind === 'nested') (await tx.doc(NestedCallDoc, runtime.taskId, 'root', null)).taskId = child;
      if (restricted) Object.assign(await tx.doc(Receipt), { driver: runtime.taskId, root: child, accepted: selected, selected });
      return { status: 'running', checkpoint: { phase: 'join', child } };
    }, context),
    join: async (task, runtime, context) => {
      const record = await runtime.waitForTask(task.state.checkpoint.child, context);
      const entryId = record.state.outcome.result?.entryId;
      const result = entryId === undefined ? (await runtime.snapshot(NestedCallDoc, runtime.taskId, 'root', context))?.result
        : (await runtime.entry(entryId, context))?.model?.[0];
      results.set(runtime.taskId, { record, result });
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), context);
    },
  }, abort: (_task, runtime, context) => runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context) });
  const Probe = defineTool({ name: 'probe', description: 'Native scope identity observation', parameters: { type: 'object', properties: {} }, replay: 'safe',
    async execute(_args, api, context) {
      const agent = await api.agent(context), models = api.models;
      observations.push({ taskId: api.taskId, conversationId: api.conversationId, cwd: api.env.cwd, agent, models });
      assert.equal(models, taskModels.get(api.taskId));
      assert.equal(api.models, models);
      return options.probe ? options.probe(api, context) : { output: [{ type: 'text', text: api.env.cwd }] };
    } });
  let oldRuns = 0, oldHooks = 0, selectedHooks = 0, prepares = 0, selectedBlocked = false;
  const Old = defineTool({ name: 'archived_only', description: 'Must not run', parameters: { type: 'object' }, replay: 'safe',
    prepareArguments(args) { prepares++; return args; }, execute() { oldRuns++; return { output: [] }; } });
  const Leaf = defineTool({ name: 'leaf', description: 'Actual native nested tool', parameters: { type: 'object' }, replay: 'safe',
    execute() { observations.push({ leaf: true }); return { output: [{ type: 'text', text: 'leaf' }] }; } });
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 32 * 1024 * 1024 });
  const registry = createRegistry();
  registry.install(defineExtension({ name: 'fixture.driver', tasks: [Driver] }));
  registry.install(defineExtension({ name: 'fixture.common', tools: [Probe, Leaf, createReadTool(), createCodemodeTool({ sandbox, models: false }), createCodemodeCheckTool({ sandbox })] }));
  registry.install(defineExtension({ name: 'fixture.old', tools: [Old], hooks: [hook(ToolTask, { beforeTool() { oldHooks++; } })] }));
  registry.install(defineExtension({ name: 'fixture.selected', hooks: [hook(ToolTask, { beforeTool() {
    selectedHooks++; if (selectedBlocked) return { block: 'selected native extension denied' };
  } })] }));
  // Private host boundary derives identity from real records and a persisted accepted fixture receipt.
  // This authority is deliberately NOT a ScheduleProduct authority implementation.
  registry.install(defineExtension({ name: 'fixture.boundary', hooks: [hook(ToolTask, {
    async toolBoundary(call, api) {
      if (!boundaryEnabled) return undefined;
      const receipt = await harness.snapshot(Receipt, ctx);
      if (!receipt?.root) return undefined;
      const accepted = receipt.accepted;
      async function validate(tx) {
        const current = await tx.doc(Receipt);
        if (current.accepted !== accepted || current.selected !== accepted || accepted !== liveSelected || !sourceCurrent) throw new Error('Fixture selection/source invalid');
        let record = await tx.task(api.taskId), found = false;
        for (let i = 0; record && i < 32; i++) {
          if (record.id === current.root) { found = record.owner === current.driver; break; }
          record = record.owner === undefined ? undefined : await tx.task(record.owner);
        }
        if (!found || (await tx.task(current.driver))?.state.status === 'terminal') throw new Error('Unindexed fixture ancestry');
        if (triggerArmed) (await tx.doc(Trigger)).n++;
      }
      return { version: 1, root: api.taskId === receipt.root, deadline,
        tools: ['read', 'probe', 'leaf'], executionConversationId: accepted,
        assertExecutionScope: validate,
        assertExecutionScopeCurrent() { if (!sourceCurrent || accepted !== liveSelected) throw new Error('Fixture finalSource invalid'); },
        async authorizeNested(name, args, context) { if (!['leaf', 'read', 'probe'].includes(name)) throw new Error('Fixture denied'); await authorize(name, args, context); },
        async sanitizeResult(value) { return value; }, async sanitizeMachine(value) { return value; } };
    },
  })] }));
  const hostOptions = { registry, models: rootModels, env(target) { envIds.push(target.conversationId); return new NodeExecutionEnv({ cwd: target.cwd }); },
    beginModelOperation(input) {
      const models = createModels(); taskModels.set(input.taskId, models);
      return { models, signal: new AbortController().signal, assertCurrent() {}, async assertFresh() {}, dispose() {} };
    }, onReport(report) { reports.push(report); } };
  async function open() {
    storage = await openNodeSqliteStorage(join(directory, 'session.sqlite'));
    harness = await Harness.open(storage, hostOptions, ctx);
  }
  await open();
  old = (await harness.root(ctx)).id;
  selected = await harness.commit(async tx => (await tx.createConversation({ ownership: { kind: 'ownerless' } })).id, ctx);
  liveSelected = selected;
  await harness.commit(async tx => {
    await configure(tx, old, { cwd: oldCwd, extensions: { add: [registry.snapshot().extension('fixture.old')], remove: [registry.snapshot().extension('fixture.selected')] } });
    await configure(tx, selected, { cwd: newCwd, extensions: { remove: [registry.snapshot().extension('fixture.old')] } });
    // Materialize a genuine base first: checkpointWhen is an UPDATE hook, not a creation hook.
    (await tx.doc(Trigger)).n = 1;
  }, ctx);
  t.after(async () => { await harness.close(ctx); await sandbox.close(); await rm(directory, { recursive: true, force: true }); });
  async function start(name, args = {}, restricted = true, conversationId = old) {
    const id = await harness.commit(tx => tx.createTask(Driver, { name, args, restricted }, { ownership: { kind: 'conversation' }, conversationId }), ctx);
    harness.resume(); return id;
  }
  async function finish(id) { await harness.waitForTask(id, ctx); return results.get(id); }
  return { start, finish, observations, results, envIds, oldCwd, newCwd, old, selected, reports,
    get harness() { return harness; }, get storage() { return storage; },
    get oldRuns() { return oldRuns; }, get oldHooks() { return oldHooks; }, get selectedHooks() { return selectedHooks; }, get prepares() { return prepares; },
    armLateSource() { triggerArmed = true; },
    disableBoundary() { boundaryEnabled = false; },
    blockSelected() { selectedBlocked = true; },
    onAuthorize(fn) { authorize = fn; },
    async changeSelection() { liveSelected = old; await harness.commit(async tx => { (await tx.doc(Receipt)).selected = old; }, ctx); },
    async revokeCallable() { await harness.commit(tx => configure(tx, selected, { tools: { remove: [Probe] } }), ctx); },
    async reopenWithoutBoundary() { await harness.close(ctx); boundaryEnabled = false; await open(); harness.resume(); },
  };
}

selectedScopeDenialContracts(test, assert, fixture);

test('selected genuine Agent/env and real task-owned Models; archived hook/catalogue/cwd never executes', async t => {
  const f = await fixture(t);
  const good = await f.finish(await f.start('probe'));
  assert.equal(good.record.state.outcome.status, 'completed');
  assert.equal(f.observations[0].conversationId, f.old);
  assert.equal(f.observations[0].cwd, f.newCwd);
  assert.equal(f.observations[0].agent.cwd, f.newCwd);
  assert.equal(f.observations[0].agent.callable.some(tool => tool.name === 'archived_only'), false);
  assert.equal(f.oldHooks, 0); assert.ok(f.selectedHooks > 0);
  assert.ok(f.envIds.every(id => id === f.selected));
  const bad = await f.finish(await f.start('archived_only'));
  assert.equal(bad.result.isError, true);
  assert.equal(f.oldRuns, 0); assert.equal(f.prepares, 0); assert.equal(f.oldHooks, 0);
});

test('selected native callable revocation refuses lookup', async t => {
  const f = await fixture(t); await f.revokeCallable();
  const result = await f.finish(await f.start('probe'));
  assert.equal(result.result.isError, true); assert.equal(f.observations.length, 0);
});

test('selection changes after authorizeNested but before admission: no child input/index persisted', async t => {
  let f;
  f = await fixture(t, { probe: async (api, context) => {
    await api.executeTool('leaf', { privateInput: 'NOT-ADMITTED' }, context, { key: 'nested' });
    return { output: [] };
  } });
  f.onAuthorize(() => f.changeSelection());
  const id = await f.start('probe'); await f.finish(id);
  const records = (await f.storage.scanTasks({ kind: 'pi.tool' }, 100, undefined, ctx)).items;
  assert.equal(records.some(record => record.input.call?.name === 'leaf'), false);
  const root = records.find(record => record.input.call?.name === 'probe');
  assert.equal(await f.harness.snapshot(NestedCallDoc, root.id, 'nested', ctx), undefined);
  assert.equal(f.observations.some(value => value.leaf), false);
});

test('actual settlement writer rechecks finalSource after serialization; no successful result publishes', async t => {
  let f;
  f = await fixture(t, { probe: async () => { f.armLateSource(); return { output: [{ type: 'text', text: 'NOT-PUBLISHED' }] }; } });
  const finished = await f.finish(await f.start('probe'));
  assert.equal(finished.record.state.outcome.status, 'faulted');
  assert.equal(finished.result, undefined);
});

test('real restricted QuickJS uses selected native read cwd and bounded evidence', async t => {
  const f = await fixture(t);
  const finished = await f.finish(await f.start('codemode_check', { code: 'return { done: true, evidence: await tools.read({path:"marker.txt"}) };' }));
  assert.equal(finished.result.isError, false);
  assert.match(JSON.stringify(finished.result.structuredOutput), /SELECTED-MARKER/);
  assert.doesNotMatch(JSON.stringify(finished.result), /ARCHIVED-MARKER/);
  assert.equal(f.oldRuns, 0); assert.equal(f.oldHooks, 0);
});

test('actual restricted native QuickJS accepts the retained 60000-character multibyte source contract', async t => {
  const f = await fixture(t);
  const tail = '\nreturn true;';
  const code = '//' + 'é'.repeat(60000 - 2 - tail.length) + tail;
  assert.equal(code.length, 60000);
  const finished = await f.finish(await f.start('codemode_check', { code }));
  assert.equal(finished.result.isError, false);
  assert.equal(finished.result.structuredOutput, true);
  assert.equal(f.oldHooks, 0);
});

test('ordinary real codemode keeps owner environment and normal tool behavior', async t => {
  const f = await fixture(t);
  const finished = await f.finish(await f.start('codemode', { code: 'console.log(await tools.read({path:"marker.txt"}));' }, false));
  assert.equal(finished.result.isError, false);
  assert.match(JSON.stringify(finished.result), /ARCHIVED-MARKER/);
  assert.doesNotMatch(JSON.stringify(finished.result), /SELECTED-MARKER/);
  assert.ok(f.oldHooks > 0);
});

test('execution-phase SQLite recovery without fresh private boundary cannot rerun a safe tool', async t => {
  const entered = gate(); let runs = 0;
  const f = await fixture(t, { probe: async (_api, context) => {
    runs++; entered.resolve();
    await new Promise((resolve, reject) => {
      const abort = () => reject(context.abortSignal.reason);
      if (context.abortSignal?.aborted) abort(); else context.abortSignal.addEventListener('abort', abort, { once: true });
    });
    return { output: [] };
  } });
  const id = await f.start('probe'); await entered.promise;
  await f.reopenWithoutBoundary();
  const finished = await f.finish(id);
  assert.equal(runs, 1); assert.notEqual(finished.record.state.outcome.status, 'completed');
  assert.equal(finished.result, undefined);
});
