// UNRUN focused shared support for private-connector and physical-speech built acceptance.
// Not a runtime/source/policy fixture. All product operations use authenticated public APIs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, rm } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fauxProvider, fauxAssistantMessage, fauxToolCall, AssistantMessageEventStream } from '@promi/runtime/models';
import { createAppPaths, openNativeApplication } from '../dist/native-bootstrap.mjs';
import { ChatClient, ChatSession, createWebSocketTransportFactory, updateModelProvider, selectModelProvider, fetchSessionTrajectory } from '../dist/client.mjs';
export { assert };
export async function wait(read, accepts, label) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) { const value = await read(); if (accepts(value)) return value; await new Promise(r => setTimeout(r, 15)); }
  throw new Error(`Timed out: ${label}`);
}
export async function digest(directory) {
  const hash = createHash('sha256');
  async function walk(dir) {
    for (const name of (await readdir(dir)).sort()) {
      if (name === '.git') continue;
      const path = join(dir, name), stat = await lstat(path); assert.ok(!stat.isSymbolicLink());
      if (stat.isDirectory()) await walk(path);
      else { assert.ok(stat.isFile()); const bytes = await readFile(path); hash.update(JSON.stringify([relative(directory, path).split(sep).join('/'), bytes.length])); hash.update(bytes); }
    }
  }
  await walk(directory); return hash.digest('hex');
}
export async function openAcceptance(root, options = {}) {
  // Parent runs with credential-free environment. Never borrow an installed/live profile.
  process.env.HOME = root; process.env.PI_OFFLINE = '1'; process.env.PROMI_MAIN_CHAT_GREETING = '0';
  process.env.PROMI_PROFILE_HOME = join(root, 'profile'); process.env.PROMI_SHARED_AGENTS_DIR = join(root, 'agents');
  process.env.PROMI_RUNTIME_REGISTRY_DIR = join(root, 'registry');
  const paths = createAppPaths({ home: root, env: {
    PROMI_PROFILE_HOME: join(root, 'profile'), PROMI_SHARED_AGENTS_DIR: join(root, 'agents'),
    PROMI_RUNTIME_REGISTRY_DIR: join(root, 'registry'),
  } });
  const faux = fauxProvider({ tokensPerSecond: Infinity }), model = faux.getModel();
  // Existing synthetic native estimator omits mandatory billing provenance. This touches
  // only the model-boundary data, never a product schema or permission decision.
  const provenance = stream => (m, transcript, o) => {
    const source = stream(m, transcript, o), output = new AssistantMessageEventStream();
    void (async () => {
      try {
        for await (const event of source) {
          const next = structuredClone(event);
          for (const message of [next.partial, next.message, next.error]) if (message?.usage?.cost) message.usage.cost.totalFromProvider = false;
          output.push(next);
        }
      } finally { output.end(); }
    })(); return output;
  };
  const provider = { ...faux.provider, stream: provenance(faux.provider.stream), streamSimple: provenance(faux.provider.streamSimple) };
  const secrets = [];
  let app, client, chat;
  const publicOnly = value => { const text = typeof value === 'string' ? value : JSON.stringify(value); for (const secret of secrets) assert.ok(!text.includes(secret), 'private value leaked to public/model channel'); return value; };
  const network = globalThis.fetch;
  try {
    app = await openNativeApplication({ ...options, paths, scriptedProviders: [provider] });
    assert.equal((await network(`${app.connection.httpOrigin}/app/state/activity`)).status, 401);
    const raw = async (path, method = 'GET', body, signal) => {
      const response = await network(`${app.connection.httpOrigin}${path}`, { method, signal, redirect: 'error', headers: { Authorization: `Bearer ${app.connection.token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = publicOnly(await response.text());
      return { status: response.status, value: text ? JSON.parse(text) : undefined, text };
    };
    const ok = async (...args) => { const r = await raw(...args); assert.ok(r.status >= 200 && r.status < 300, r.text); return r.value; };
    const respond = (i, answer) => ok(`/app/interactions/${i.id}/respond`, 'POST', { interactionId: i.id, ...answer });
    const noDialog = async i => { throw new Error(`Unexpected interaction: ${i.kind}/${i.title ?? i.details?.pluginId}`); };
    async function during(operation, handle = noDialog) {
      let settled = false, value, failure;
      // Immediate rejection handler; assertion failures in UI driver cannot cause unhandled rejection.
      const pending = Promise.resolve().then(operation).then(v => { settled = true; value = v; }, e => { settled = true; failure = e; });
      const seen = new Set();
      await wait(async () => {
        if (settled) return true;
        for (const i of (await ok('/app/state/activity')).state.interactions) {
          if (seen.has(i.id)) continue; seen.add(i.id); await handle(i);
        }
        return settled;
      }, Boolean, 'genuine broker workflow');
      await pending; if (failure) throw failure; return value;
    }
    await updateModelProvider(app.connection, provider.id, { enabled: true });
    await selectModelProvider(app.connection, provider.id, model.id);
    client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
    chat = await ChatSession.create(client, { name: 'Private built acceptance', model: { provider: provider.id, id: model.id } });
    const trajectory = async () => publicOnly(await fetchSessionTrajectory(app.connection, chat.id));
    const transcript = () => publicOnly(chat.state.transcript);
    let turnNumber = 0;
    async function turn(code, handle = noDialog) {
      const marker = `ACCEPTANCE_TURN_${++turnNumber}_DONE`, old = new Set(transcript().map(i => i.id));
      faux.setResponses([
        input => { publicOnly(input.messages); return fauxAssistantMessage(fauxToolCall('codemode', { code }), { stopReason: 'toolUse' }); },
        input => { publicOnly(input.messages); return fauxAssistantMessage(marker); },
      ]);
      await during(async () => {
        await chat.submit(`Perform only the explicit scratch acceptance operation ${turnNumber}.`);
        await wait(transcript, items => items.some(i => i.role === 'assistant' && i.status === 'complete' && i.content.some(p => p.type === 'text' && p.text.includes(marker))), marker);
      }, handle);
      await trajectory();
      return JSON.stringify(transcript().filter(i => !old.has(i.id)));
    }
    async function createKey(name, secret) {
      secrets.push(secret);
      const status = await ok('/app/vault');
      return ok('/app/vault/keys', 'POST', { key: name, value: secret, expectedRevision: status.revision });
    }
    async function choose(i, plugin, endpoint, entry, name) {
      assert.equal(i.kind, 'credential_select'); assert.equal(i.sessionId, chat.id);
      assert.equal(i.details.pluginId, plugin); assert.equal(i.details.field, 'apiKey'); assert.equal(i.details.destination, endpoint);
      const list = await ok('/app/vault/keys');
      assert.ok(list.entries.some(e => e.id === entry.id && e.key === name));
      await respond(i, { kind: 'credential_select', selection: { reference: `{{${name}}}`, entryId: entry.id, revision: list.revision } });
    }
    await ok('/app/vault/setup', 'POST', { password: 'SYNTHETIC_PRIVATE_ACCEPTANCE_PASSWORD_1234' });
    return { app, paths, chat, raw, ok, respond, during, turn, choose, createKey, trajectory, transcript, publicOnly,
      async close() { try { await chat.dispose(); } finally { try { await client.dispose(); } finally { await app.close(); } } } };
  } catch (error) {
    try { await chat?.dispose(); } finally { try { await client?.dispose(); } finally { await app?.close(); } }
    throw error;
  }
}
export async function removeScratch(root) { await rm(root, { recursive: true, force: true }); }
