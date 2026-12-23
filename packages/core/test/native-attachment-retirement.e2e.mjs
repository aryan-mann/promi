// Real built normal core + production ChatClient/ChatSession. Only inference is
// scripted. This proves attachment semantics, not React effect scheduling.
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatClient, ChatSession, createWebSocketTransportFactory } from '../dist/client.mjs';
import { fauxAssistantMessage } from '@promi/runtime/models';
import { context } from '@promi/runtime/native';
import { assert, acceptance, wait } from './native-mcp-acceptance-support.mjs';
for (const name of Object.keys(process.env)) if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error('Credential-free process required');
const root = await realpath(await mkdtemp(join(tmpdir(), 'promi-native-attachment-')));
let f, client, current;
const views = new Set();
const text = item => item.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
try {
  f = await acceptance(root);
  const connection = f.app().connection;
  client = await ChatClient.connect({ serverId: connection.serverId, transport: createWebSocketTransportFactory(connection) });
  current = await ChatSession.create(client, { name: 'Native replacement identity', model: f.model }); views.add(current);
  const id = current.id;
  await f.turn(current, 'codemode', { code: 'console.log("FIRST_NATIVE_TURN");' });
  const original = current, oldAttachment = original.attachment.attachmentId;
  const first = (await f.trajectory(current)).items.findLast(item => item.role === 'user'); assert.ok(first);
  const rewound = await f.ok(`/app/sessions/${id}/rewind`, 'POST', { messageId: first.id });
  assert.equal(rewound.text, text(first));
  await wait(() => original.attached, value => !value, 'real original view retirement');
  assert.equal(client.connected, true, 'same authenticated presentation remains connected');
  await assert.rejects(original.submit('STALE_VIEW_MUST_NOT_SUBMIT'), /detached/iu);
  current = await ChatSession.open(client, id); views.add(current);
  assert.equal(current.id, id); assert.notEqual(current.attachment.attachmentId, oldAttachment);
  await original.dispose();
  assert.equal(current.attached, true, 'late release of retired identity cannot detach its successor');
  assert.ok(!(JSON.stringify(await f.trajectory(current))).includes('STALE_VIEW_MUST_NOT_SUBMIT'));
  assert.ok(!(await f.trajectory(current)).items.some(item => item.id === first.id));
  await f.turn(current, 'codemode', { code: 'console.log("EXPLICIT_NEW_NATIVE_TURN");' });
  const selected = (await f.trajectory(current)).items.findLast(item => item.role === 'user'); assert.ok(selected);
  const selectedText = text(selected), beforeReplay = current;
  f.faux.setResponses([fauxAssistantMessage('NATIVE_REPLAY_ONCE')]);
  await f.ok(`/app/sessions/${id}/replay`, 'POST', { messageId: selected.id, model: f.model });
  await wait(() => beforeReplay.attached, value => !value, 'replay retires old view');
  await assert.rejects(beforeReplay.submit('STALE_REPLAY_MUST_NOT_SUBMIT'), /detached/iu);
  current = await ChatSession.open(client, id); views.add(current);
  assert.notEqual(current.attachment.attachmentId, beforeReplay.attachment.attachmentId);
  await wait(() => current.state.transcript, items => items.some(item => item.role === 'assistant' && item.status === 'complete' && text(item) === 'NATIVE_REPLAY_ONCE'), 'actual replay response');
  const replayed = (await f.trajectory(current)).items;
  assert.equal(replayed.filter(item => item.role === 'user' && text(item) === selectedText).length, 1, 'hydration must not duplicate accepted replay');
  assert.equal(replayed.filter(item => item.role === 'assistant' && text(item) === 'NATIVE_REPLAY_ONCE').length, 1);
  assert.ok(!JSON.stringify(replayed).includes('STALE_REPLAY_MUST_NOT_SUBMIT'));
  await beforeReplay.dispose(); assert.equal(current.attached, true);
  // Native reset appends a real context boundary; unlike rewind/replay it does
  // NOT replace the conversation or its presentation attachment.
  const resetAttachment = current.attachment.attachmentId;
  const conversation = await f.app().runtime.conversation(id);
  const beforeReset = await conversation.entries({ order: 'descending' }, 100, undefined, context.BACKGROUND_CONTEXT);
  await current.submit('/reset');
  const afterReset = await conversation.entries({ order: 'descending' }, 100, undefined, context.BACKGROUND_CONTEXT);
  assert.equal(afterReset.items.filter(item => item.kind === 'pi.reset').length, beforeReset.items.filter(item => item.kind === 'pi.reset').length + 1);
  assert.equal(current.attachment.attachmentId, resetAttachment); assert.equal(current.attached, true);
  const beforeMove = current;
  current = await ChatSession.create(client, { name: 'Explicit other destination', model: f.model }); views.add(current);
  assert.notEqual(current.id, id); await wait(() => beforeMove.attached, value => !value, 'selection retires previous view');
  await beforeMove.dispose(); assert.equal(current.attached, true);
  await f.turn(current, 'codemode', { code: 'console.log("ONLY_SELECTED_DESTINATION");' });
  assert.ok(JSON.stringify(await f.trajectory(current)).includes('ONLY_SELECTED_DESTINATION'));
  assert.ok(!JSON.stringify(await f.ok(`/app/sessions/${id}/trajectory`)).includes('ONLY_SELECTED_DESTINATION'));
} finally {
  try { await current?.abort().catch(() => {}); for (const view of views) await view.dispose(); }
  finally { try { await client?.dispose(); } finally { try { await f?.close(); } finally { await rm(root, { recursive: true, force: true }); } } }
}
process.stderr.write('Native attachment rewind/replay/retained-reset/late-release/destination workflow completed; renderer scheduling remains separate\n');
