// UNRUN. Built normal application, authenticated HTTP/Chord, real native tasks/SQLite.
// Only the model provider is synthetic. No abort/withdraw or direct task fabrication.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { context } from "@promi/runtime/native";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, AssistantMessageEventStream } from "@promi/runtime/models";
import { openNativeApplication, createAppPaths } from "../dist/native-bootstrap.mjs";
import { ChatClient, ChatSession, createWebSocketTransportFactory, updateModelProvider, selectModelProvider,
  fetchCoreStateSection, updatePlugin, respondToInteraction, fetchSessionTrajectory } from "../dist/client.mjs";
for (const name of Object.keys(process.env)) if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Use a credential-free environment");
const root = await realpath(await mkdtemp(join(tmpdir(), "promi-native-app-shutdown-")));
process.env.HOME = root; process.env.PI_OFFLINE = "1";
process.env.PROMI_PROFILE_HOME = join(root, "profile"); process.env.PROMI_SHARED_AGENTS_DIR = join(root, "shared");
process.env.PROMI_RUNTIME_REGISTRY_DIR = join(root, "registry");
const paths = createAppPaths(), faux = fauxProvider({ tokensPerSecond: Infinity }), model = faux.getModel();
const provenance = stream => (model, input, options) => {
  const output = new AssistantMessageEventStream(), source = stream(model, input, options);
  void (async () => { for await (const event of source) { const next = structuredClone(event);
    for (const message of [next.partial, next.message, next.error]) if (message?.usage?.cost) message.usage.cost.totalFromProvider = false;
    output.push(next);
  } output.end(); })(); return output;
};
const provider = { ...faux.provider, stream: provenance(faux.provider.stream), streamSimple: provenance(faux.provider.streamSimple) };
async function until(read, predicate, label) {
  const end = Date.now() + 30000;
  while (Date.now() < end) { const value = await read(); if (predicate(value)) return value; await new Promise(r => setTimeout(r, 20)); }
  throw new Error(`Timed out: ${label}`);
}
async function within(promise, label) {
  let timeout; try { return await Promise.race([promise, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(label)), 10000); })]); }
  finally { clearTimeout(timeout); }
}
let app, client, chat;
try {
  app = await openNativeApplication({ paths, scriptedProviders: [provider] });
  assert.equal((await fetch(`${app.connection.httpOrigin}/health`)).status, 401);

  await updateModelProvider(app.connection, provider.id, { enabled: true }); await selectModelProvider(app.connection, provider.id, model.id);
  client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
  chat = await ChatSession.create(client, { name: "Keep future return", model: { provider: provider.id, id: model.id } });
  // Turning it on in Settings is the approval: no code prompt.
  await updatePlugin(app.connection, "todo-board", { preference: "enabled" });
  // Exercise actual plugin code/resource ownership, not just an enabled manifest.
  faux.setResponses([fauxAssistantMessage(fauxToolCall("codemode", { code: 'console.log(await tools.todo_board_add({title:"survives shutdown"}));' }), { stopReason: "toolUse" }), fauxAssistantMessage("TODO_STORED")]);
  await chat.submit("Add the requested scratch card.");
  await until(() => fetchSessionTrajectory(app.connection, chat.id), s => JSON.stringify(s).includes("TODO_STORED"), "actual plugin mutation");
  faux.setResponses([fauxAssistantMessage(fauxToolCall("wait", { kind: "deferred", title: "Future saved return", reminder: "FUTURE_RETURN_PRESERVED", afterSeconds: 3600 }), { stopReason: "toolUse" }), fauxAssistantMessage("FUTURE_SAVED")]);
  await chat.submit("Schedule this requested return for one hour from now.");
  await until(() => fetchSessionTrajectory(app.connection, chat.id), s => JSON.stringify(s).includes("FUTURE_SAVED"), "native future wait");
  const chatId = chat.id;
  const waits = async () => {
    const response = await fetch(`${app.connection.httpOrigin}/app/sessions/${chatId}/deferred-waits`, { headers: { Authorization: `Bearer ${app.connection.token}` } });
    assert.equal(response.status, 200); return response.json();
  };
  const before = await until(waits, value => value.waits.length === 1, "saved future return").catch(async error => {
    process.stderr.write(JSON.stringify(await fetchSessionTrajectory(app.connection, chatId)) + "\n");
    throw error;
  });
  const pending = await app.runtime.engine.inspect(context.BACKGROUND_CONTEXT);
  assert.ok(pending.tasks.length > 0, "future native graph must NOT be empty at shutdown");
  const old = app;
  await within(Promise.all([old.close(), old.close()]), "shutdown waited for a future anchor/publication barrier");
  await old.runtime.engine.closed;
  await client.dispose(); client = undefined; chat = undefined; app = undefined;
  const db = new DatabaseSync(join(paths.stateDir, "todo.sqlite"), { readOnly: true });
  try { assert.equal(db.prepare("SELECT title FROM cards").get().title, "survives shutdown"); assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok"); } finally { db.close(); }
  // This also proves the real profile lock/runtime storage was released, without wiping it.
  app = await openNativeApplication({ paths, scriptedProviders: [provider], startPaused: true });
  assert.deepEqual((await waits()).waits.map(w => [w.id, w.dueAt]), before.waits.map(w => [w.id, w.dueAt]));
  assert.ok((await app.runtime.engine.inspect(context.BACKGROUND_CONTEXT)).tasks.length > 0, "pending native work survived close/reopen");
  // Sources are NOT auto-reapproved on restart merely because a preference was saved.
  const settings = await fetchCoreStateSection(app.connection, "settings");
  assert.equal(settings.state.plugins.find(p => p.id === "todo-board").enabled, false);
  await within(app.close(), "paused reopen shutdown hung on saved future work"); app = undefined;
} finally {
  await client?.dispose(); await app?.close(); await rm(root, { recursive: true, force: true });
}
