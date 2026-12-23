// UNRUN proposal. Install in packages/core/test after applying edits.json and copying
// native-retained-input.ts to packages/core/src. Uses real built normal application.
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatClient, ChatSession, createWebSocketTransportFactory, rewindSessionInput } from '../dist/client.mjs';
import { createAppPaths, openNativeApplication } from '../dist/native-bootstrap.mjs';
import { fauxProvider, fauxAssistantMessage, AssistantMessageEventStream } from '@promi/runtime/models';
import { context } from '@promi/runtime/native';
import { wait } from './native-mcp-acceptance-support.mjs';
for (const name of Object.keys(process.env)) if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error('Credential-free process required');
const bg = context.BACKGROUND_CONTEXT;
const root = await realpath(await mkdtemp(join(tmpdir(), 'promi-image-rewind-')));
const image = { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' };
let app, client, current;
const views = new Set();
const text = item => item.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
try {
  process.env.HOME = root; process.env.PI_OFFLINE = '1'; process.env.PROMI_MAIN_CHAT_GREETING = '0';
  process.env.PROMI_PROFILE_HOME = join(root, 'profile'); process.env.PROMI_SHARED_AGENTS_DIR = join(root, 'agents'); process.env.PROMI_RUNTIME_REGISTRY_DIR = join(root, 'registry');
  const faux = fauxProvider({ tokensPerSecond: Infinity, models: [
    { id: 'vision', input: ['text', 'image'] }, { id: 'vision-other', input: ['text', 'image'] }, { id: 'text-only', input: ['text'] },
  ] });
  // Actual SDK FauxProvider/config, not a hand-built ProviderModel catalogue.
  // Match built acceptance provenance handling: synthetic inference must not
  // masquerade as a provider-reported monetary bill.
  const provenance = stream => (m, input, options) => {
    const source = stream(m, input, options), out = new AssistantMessageEventStream();
    void (async () => { try { for await (const event of source) {
      const copy = structuredClone(event);
      for (const message of [copy.partial, copy.message, copy.error]) if (message?.usage?.cost) message.usage.cost.totalFromProvider = false;
      out.push(copy);
    } } finally { out.end(); } })(); return out;
  };
  app = await openNativeApplication({ paths: createAppPaths(), scriptedProviders: [{ ...faux.provider, stream: provenance(faux.provider.stream), streamSimple: provenance(faux.provider.streamSimple) }] });
  const model = { provider: faux.provider.id, id: 'vision' }, textModel = { ...model, id: 'text-only' };
  const raw = async (path, body, method = 'POST') => {
    const response = await fetch(`${app.connection.httpOrigin}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(30000), headers: { Authorization: `Bearer ${app.connection.token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, value: await response.json() };
  };
  const ok = async (...args) => { const result = await raw(...args); assert.ok(result.status >= 200 && result.status < 300, JSON.stringify(result)); return result.value; };
  await ok(`/app/models/providers/${model.provider}`, { enabled: true }, 'PATCH');
  await ok(`/app/models/providers/${model.provider}/selection`, { modelId: model.id });
  client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
  current = await ChatSession.create(client, { name: 'Retained image input', model }); views.add(current);
  const id = current.id;
  const trajectory = () => ok(`/app/sessions/${id}/trajectory`, undefined, 'GET');
  const native = () => app.runtime.conversation(id);
  const settle = async label => {
    await wait(() => current.state.transcript, items => items.some(item => item.role === 'assistant' && item.status === 'complete' && text(item) === label), label);
    await (await native()).waitForIdle(bg);
  };
  let calls = 0;
  const expectInput = (label, input) => faux.setResponses([ctx => {
    calls++;
    const last = ctx.messages.findLast(m => m.role === 'user'); assert.ok(last);
    const expected = input.images.length ? [{ type: 'text', text: input.text }, ...input.images.map(i => ({ type: 'image', ...i }))] : input.text;
    assert.deepEqual(last.content, expected, 'exact retained bytes, MIME, text and ordering in actual inference context');
    if (label.endsWith('-1')) assert.ok(ctx.messages.filter(m => m.role === 'user' && m !== last).some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'image' && b.data === image.data && b.mimeType === image.mimeType)), 'prefix-history image survives the real native fork');
    return fauxAssistantMessage(label);
  }]);
  const reopen = async old => {
    await wait(() => old.attached, attached => !attached, 'actual retirement');
    await assert.rejects(old.submit('STALE_IMAGE_VIEW'), /detached/iu);
    current = await ChatSession.open(client, id); views.add(current);
    assert.notEqual(current.attachment.attachmentId, old.attachment.attachmentId);
    await old.dispose(); assert.equal(current.attached, true);
  };
  for (const [index, originalText] of ['image with text', ''].entries()) {
    const input = { text: originalText, images: [image] };
    expectInput(`original-${index}`, input);
    // ChatSession.submit is genuinely TEXT ONLY today. Images enter via the
    // production HTTP SessionMessage contract; the real view observes them.
    await ok(`/app/sessions/${id}/messages`, input); await settle(`original-${index}`);
    let target = (await trajectory()).items.findLast(item => item.role === 'user'); assert.ok(target);
    const source = await native(), callCount = calls;
    const plain = await raw(`/app/sessions/${id}/rewind`, { messageId: target.id });
    assert.equal(plain.status, 409); assert.match(plain.value.error, /attachment-aware/iu);
    assert.equal((await native()).id, source.id); assert.equal(calls, callCount);
    const noVision = await raw(`/app/sessions/${id}/replay`, { messageId: target.id, model: textModel });
    assert.equal(noVision.status, 409); assert.equal((await native()).id, source.id); assert.equal(calls, callCount);
    const old = current;
    const restored = await rewindSessionInput(app.connection, id, target.id);
    assert.equal(restored.text, input.text); assert.deepEqual(restored.images, input.images);
    assert.match(restored.attachmentNotice, /not stored.*cannot be recovered/iu);
    await reopen(old);
    assert.ok(!(await trajectory()).items.some(item => item.id === target.id));
    // Explicit edit submission consumes the returned real input, not a silent retry.
    const edited = { text: input.text ? `${input.text} edited` : '', images: restored.images };
    expectInput(`edit-${index}`, edited);
    await ok(`/app/sessions/${id}/messages`, edited); await settle(`edit-${index}`);
    target = (await trajectory()).items.findLast(item => item.role === 'user');
    const beforeReplay = current, replayCount = calls;
    expectInput(`replay-${index}`, edited);
    await ok(`/app/sessions/${id}/replay`, { messageId: target.id, model: index === 0 ? { ...model, id: 'vision-other' } : model });
    await reopen(beforeReplay); await settle(`replay-${index}`);
    assert.equal(calls, replayCount + 1, 'one fresh native replay, no accepted-mutation retry');
    const items = (await trajectory()).items;
    assert.equal(items.filter(item => item.role === 'user' && text(item) === edited.text).length, 1);
    assert.equal(items.filter(item => item.role === 'assistant' && text(item) === `replay-${index}`).length, 1);
    assert.ok(!JSON.stringify(items).includes('STALE_IMAGE_VIEW'));
  }
  // Real SDK immutable entries can contain input outside the product contract.
  // Seed through the actual native write API, not a fake engine/model registry.
  for (const bad of [
    { type: 'image', mimeType: 'image/svg+xml', data: Buffer.from('<svg/>').toString('base64') },
    { type: 'image', mimeType: 'image/jpeg', data: image.data },
    { type: 'image', ...image, originalFilename: 'unsupported-metadata.png' },
  ]) {
    const source = await native();
    const submission = await source.submit({ type: 'write', entry: { kind: 'pi.user', model: [{ role: 'user', content: [bad], timestamp: Date.now() }] } }, bg);
    await submission.wait(bg);
    const entries = await source.entries({ order: 'descending' }, 1, undefined, bg), target = entries.items[0]; assert.equal(target.kind, 'pi.user');
    const before = JSON.stringify(await source.entries({ order: 'ascending' }, 200, undefined, bg)), count = calls;
    for (const operation of ['rewind', 'replay']) {
      const refusal = await raw(`/app/sessions/${id}/${operation}`, { messageId: `d-${target.id}-0`, ...(operation === 'replay' ? { model } : { retainImages: true }) });
      assert.equal(refusal.status, 409); assert.match(refusal.value.error, /source image/iu);
      assert.equal((await native()).id, source.id); assert.equal(calls, count);
      assert.equal(JSON.stringify(await source.entries({ order: 'ascending' }, 200, undefined, bg)), before);
    }
  }
} finally {
  try { await current?.abort().catch(() => {}); for (const view of views) await view.dispose(); }
  finally { try { await client?.dispose(); } finally { try { await app?.close(); } finally { await rm(root, { recursive: true, force: true }); } } }
}
process.stderr.write('Retained image workflow completed (only if executed successfully); no renderer/human acceptance asserted\n');
