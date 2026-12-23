// Workflow tests use the compiled normal application.
// No private owner, permission judge, loader, source, lease or engine is substituted.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fauxProvider, fauxAssistantMessage, fauxToolCall, AssistantMessageEventStream } from '@promi/runtime/models';
import { createAppPaths, openNativeApplication } from '../dist/native-bootstrap.mjs';
import { context } from '@promi/runtime/native';
import { ChatClient, ChatSession, createWebSocketTransportFactory } from '../dist/client.mjs';
export { assert };
export async function wait(read, predicate, label) {
  const end = Date.now() + 30000;
  for (;;) { const value = await read(); if (predicate(value)) return value;
    assert.ok(Date.now() < end, `Timed out: ${label}`); await new Promise(r => setTimeout(r, 20)); }
}
export async function acceptance(root, { beforeOpen, afterOpen, secrets = [], applicationOptions = {}, observeProviderCall, decorateProvider = provider => provider } = {}) {
  process.env.HOME = root; process.env.PI_OFFLINE = '1'; process.env.PROMI_MAIN_CHAT_GREETING = '0';
  process.env.PROMI_PROFILE_HOME = join(root, 'profile'); process.env.PROMI_SHARED_AGENTS_DIR = join(root, 'agents');
  process.env.PROMI_RUNTIME_REGISTRY_DIR = join(root, 'registry');
  const paths = createAppPaths(); await beforeOpen?.(paths);
  const faux = fauxProvider({ tokensPerSecond: Infinity }), model = faux.getModel();
  const provenance = (stream, kind) => (m, input, o) => {
    observeProviderCall?.({ kind, model: { provider: m.provider, id: m.id }, input });
    const source = stream(m, input, o), out = new AssistantMessageEventStream();
    void (async () => { try { for await (const event of source) {
      const copy = structuredClone(event);
      for (const message of [copy.partial, copy.message, copy.error]) if (message?.usage?.cost) message.usage.cost.totalFromProvider = false;
      out.push(copy);
    } } finally { out.end(); } })(); return out;
  };
  const provider = decorateProvider({ ...faux.provider, stream: provenance(faux.provider.stream, 'stream'), streamSimple: provenance(faux.provider.streamSimple, 'streamSimple') });
  let app, serial = 0; const views = new Set(), clients = new Set();
  const publicOnly = value => { const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) assert.ok(!text.includes(secret), 'private value reflected to public/model channel'); return value; };
  async function open(extra = {}) { app = await openNativeApplication({ ...applicationOptions, ...extra, paths, scriptedProviders: [provider] }); }
  async function disconnect() {
    for (const chat of views) { await chat.abort().catch(() => {}); await chat.dispose(); } views.clear();
    for (const client of clients) await client.dispose(); clients.clear(); await app?.close();
  }
  try {
  await open();
  // Optional profile-local fixture data follows the real fresh-profile claim.
  await afterOpen?.(paths);
  const raw = async (path, method = 'GET', body) => {
    const response = await fetch(`${app.connection.httpOrigin}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Authorization: `Bearer ${app.connection.token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = publicOnly(await response.text()); return { status: response.status, value: text ? JSON.parse(text) : null };
  };
  const ok = async (...args) => { const r = await raw(...args); assert.ok(r.status >= 200 && r.status < 300, `HTTP ${args[0]}: ${JSON.stringify(r)}`); return r.value; };
  const state = async name => (await ok(`/app/state/${name}`)).state;
  const respond = (i, answer) => ok(`/app/interactions/${i.id}/respond`, 'POST', { interactionId: i.id, ...answer });
  const unexpected = async i => { throw new Error(`Unexpected broker request: ${i.kind}/${i.title}`); };
  async function during(operation, handle = unexpected) {
    let settled = false, result, failure;
    const pending = Promise.resolve().then(operation).then(v => { settled = true; result = v; }, e => { settled = true; failure = e; });
    const seen = new Set();
    try {
      await wait(async () => {
        // Check pending interactions even on the last turn. Unexpected UI fails
        // closed and is cancelled, never approved to make a test progress.
        for (const i of (await state('activity')).interactions) if (!seen.has(i.id)) {
          seen.add(i.id);
          try { await handle(i); } catch (error) { await respond(i, { kind: 'cancel' }).catch(() => {}); throw error; }
        }
        return settled;
      }, Boolean, 'bounded real broker operation');
    } catch (error) {
      for (const i of (await state('activity')).interactions) await respond(i, { kind: 'cancel' }).catch(() => {});
      for (const chat of views) await chat.abort().catch(() => {});
      throw error;
    }
    await pending; if (failure) throw failure; return result;
  }
  await ok(`/app/models/providers/${provider.id}`, 'PATCH', { enabled: true });
  await ok(`/app/models/providers/${provider.id}/selection`, 'POST', { modelId: model.id });
  async function view(id) {
    const client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) }); clients.add(client);
    const chat = id ? await ChatSession.open(client, id) : await ChatSession.create(client, { name: 'MCP built acceptance', model: { provider: provider.id, id: model.id } }); views.add(chat); return chat;
  }
  const trajectory = async chat => publicOnly(await ok(`/app/sessions/${chat.id}/trajectory`));
  const toolText = item => item.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
  async function turn(chat, name, args, { discover = [], handle = unexpected, error = false, inspectInput = () => {} } = {}) {
    const id = `acceptance-${++serial}`, old = new Set((await trajectory(chat)).items.map(i => i.id));
    const actualAgent = await (await app.runtime.conversation(chat.id)).agent(context.BACKGROUND_CONTEXT);
    for (const target of discover) assert.ok(actualAgent.tools.some(t => t.name === target) || actualAgent.deferred.some(t => t.name === target), `Actual native target unavailable: ${target}`);
    // Discovery persists on the actual branch. A second search must not pretend
    // an already offered tool is still in the SDK's not-yet-offered deferred set.
    discover = discover.filter(target => actualAgent.deferred.some(t => t.name === target));
    const offered = actualAgent.tools.map(t => t.name);
    const responses = discover.map((target, index) => input => {
      publicOnly(input.messages);
      if (index) assert.ok(input.messages.some(m => m.role === 'toolResult' && m.toolCallId === `${id}-search-${index - 1}` && !m.isError && JSON.stringify(m.content).includes(discover[index - 1])), 'previous actual native discovery must succeed');
      return fauxAssistantMessage(fauxToolCall('tool_search', { query: target, limit: 1 }, { id: `${id}-search-${index}` }), { stopReason: 'toolUse' });
    });
    responses.push(input => {
      publicOnly(input.messages); inspectInput(input);
      if (discover.length) assert.ok(input.messages.some(m => m.role === 'toolResult' && m.toolCallId === `${id}-search-${discover.length - 1}` && !m.isError && JSON.stringify(m.content).includes(discover.at(-1))), 'actual native discovery must precede deferred invocation');
      return fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: 'toolUse' });
    }, input => { publicOnly(input.messages); return fauxAssistantMessage(`Finished ${id}`); });
    faux.setResponses(responses);
    try {
      await during(async () => {
        await chat.submit(`Perform scratch operation ${serial}.`);
        await wait(() => chat.state.transcript, items => items.some(i => i.role === 'assistant' && i.status === 'complete' && i.content.some(c => c.type === 'text' && c.text === `Finished ${id}`)), 'model settlement');
      }, handle);
    } catch (failure) {
      const observed = (await trajectory(chat)).items.filter(i => !old.has(i.id)).slice(-12);
      throw new Error(`Native turn ${id} failed: ${JSON.stringify(observed)}`, { cause: failure });
    }
    const items = (await trajectory(chat)).items.filter(i => !old.has(i.id));
    const result = items.findLast(i => i.role === 'tool' && i.toolName === name); assert.ok(result, `Actual trajectory tool result ${name}`);
    assert.equal(result.isError, error, JSON.stringify({ result, offered })); return result;
  }
  async function policies(rules) {
    const current = (await ok('/app/security/policies')).policies, id = 'scratch-mcp';
    return ok('/app/security/policies', 'PUT', { ...current, policies: [...current.policies.filter(p => p.id !== id), { id, name: 'Scratch MCP restrictions', rules }], activePolicyIds: [...new Set([...current.activePolicyIds, id])] });
  }
  return { paths, model: { provider: provider.id, id: model.id }, view, raw, ok, state, respond, during, turn, trajectory, toolText, policies, publicOnly,
    app: () => app, faux, async reopen(extra) { await disconnect(); await open(extra); }, close: disconnect };
  } catch (error) { await disconnect(); throw error; }
}
