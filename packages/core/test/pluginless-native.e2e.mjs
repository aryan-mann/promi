// UNRUN proposal. Execute only against an adopted built candidate under plain Node.
// The only deterministic substitute is the native scripted MODEL PROVIDER.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { context } from "@promi/runtime/native";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { createAppPaths, openPluginlessNativeApplication } from "../dist/native-bootstrap.mjs";
import {
  ChatClient, ChatSession, createWebSocketTransportFactory, fetchCoreStateSection,
  updateModelProvider, selectModelProvider, updateSecurityPolicies, respondToInteraction,
  fetchSessionTrajectory, reloadApp, sendQueuedMessages, editQueuedMessage,
} from "../dist/client.mjs";

// Refuse inherited accounts/environment at this test boundary. Run from a parent-created
// clean environment as documented; do not silently sanitize an already live app process.
for (const name of Object.keys(process.env)) {
  if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Use a credential-free test environment");
}
const root = await realpath(await mkdtemp(join(tmpdir(), "promi-pluginless-e2e-")));
process.env.HOME = root;
process.env.PI_OFFLINE = "1";
process.env.PROMI_PROFILE_HOME = join(root, "profile");
process.env.PROMI_SHARED_AGENTS_DIR = join(root, "agents");
const paths = createAppPaths();
const faux = fauxProvider({ tokensPerSecond: 60 });
const provider = faux.provider, model = provider.getModels()[0];
assert.ok(model, "native scripted provider needs a genuine model");
let app, client, chat;
let stage = "native bootstrap";
const failures = [];
const deadline = async (read, predicate, label) => {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const value = await read(); if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out: ${label}`);
};
const transcriptText = chat => JSON.stringify(chat.state.transcript);
const connect = connection => ChatClient.connect({ serverId: connection.serverId, transport: createWebSocketTransportFactory(connection) });
const settings = () => fetchCoreStateSection(app.connection, "settings");
const respond = async confirmed => {
  const activity = await deadline(() => fetchCoreStateSection(app.connection, "activity"),
    envelope => envelope.state.interactions.some(i => i.kind === "confirm"), "actual consent dialog");
  const request = activity.state.interactions.find(i => i.kind === "confirm");
  assert.ok(request);
  await respondToInteraction(app.connection, { interactionId: request.id, kind: "confirm", confirmed });
};
try {
  app = await openPluginlessNativeApplication({ paths, scriptedProviders: [provider] });
  stage = "model settings";
  // Real authenticated HTTP configuration, not direct preference/store injection.
  await updateModelProvider(app.connection, provider.id, { enabled: true });
  await selectModelProvider(app.connection, provider.id, model.id);
  assert.equal((await settings()).state.pluginMode, "disabled");
  assert.deepEqual((await settings()).state.plugins, []);
  assert.equal((await fetch(`${app.connection.httpOrigin}/health`)).status, 401);
  stage = "chat attachment";
  client = await connect(app.connection);
  chat = await ChatSession.create(client, { name: "Native scratch", model: { provider: provider.id, id: model.id } });
  const chatId = chat.id, allowed = join(paths.workspaceDir, "approved.txt"), denied = join(paths.workspaceDir, "denied.txt");
  const security = (await settings()).state.security.policies;
  await updateSecurityPolicies(app.connection, { revision: security.revision, activePolicyIds: [...security.activePolicyIds, "scratch-confirm"],
    judge: security.judge, seeded: security.seeded, policies: [...security.policies, {
      id: "scratch-confirm", name: "Scratch writes need consent", rules: [{ id: "ask-write", tools: ["write"], effect: "ask", when: true }],
    }] });
  stage = "approved native write";
  faux.setResponses([fauxAssistantMessage(fauxToolCall("write", { path: allowed, content: "APPROVED_CONTENT" }), { stopReason: "toolUse" }), fauxAssistantMessage("APPROVED_DONE")]);
  await chat.submit("Write the approved scratch file");
  await respond(true);
  await deadline(() => transcriptText(chat), text => text.includes("APPROVED_DONE"), "approved write final answer");
  assert.equal(await readFile(allowed, "utf8"), "APPROVED_CONTENT");
  stage = "denied native write";
  faux.setResponses([fauxAssistantMessage(fauxToolCall("write", { path: denied, content: "MUST_NOT_EXIST" }), { stopReason: "toolUse" }), fauxAssistantMessage("DENIED_DONE")]);
  await chat.submit("Request another scratch write"); await respond(false);
  await deadline(() => transcriptText(chat), text => text.includes("DENIED_DONE"), "denied write settlement");
  await assert.rejects(access(denied));

  stage = "native tools and QuickJS";
  // Actual native core read/edit/ls, product tool and nested QuickJS pipeline.
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("read", { path: allowed }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("edit", { path: allowed, edits: [{ oldText: "APPROVED_CONTENT", newText: "EDITED_CONTENT" }] }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("ls", { path: paths.workspaceDir }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("tool_search", { query: "chat_resources links", limit: 1 }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("chat_resources", { kind: "read" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("codemode", { code: `const text = await tools.read({path: ${JSON.stringify(allowed)}}); console.log('NESTED_READ:' + text);` }), { stopReason: "toolUse" }),
    fauxAssistantMessage("CORE_TOOLS_DONE"),
  ]);
  await chat.submit("Read, edit and list the scratch file and read my links");
  await deadline(() => transcriptText(chat), text => text.includes("CORE_TOOLS_DONE"), "real tools and product owner");
  assert.equal(await readFile(allowed, "utf8"), "EDITED_CONTENT");
  assert.ok(chat.state.transcript.some(i => i.role === "tool" && i.toolName === "codemode" && !i.isError && JSON.stringify(i.content).includes("NESTED_READ:EDITED_CONTENT")));
  assert.ok(chat.state.transcript.some(i => i.role === "tool" && i.toolName === "tool_search" && !i.isError && JSON.stringify(i.content).includes("chat_resources")));
  stage = "protected native Bash";
  faux.setResponses([fauxAssistantMessage(fauxToolCall("bash", { usage: "Print a scratch marker", command: "printf NATIVE_BASH_MARKER" }), { stopReason: "toolUse" }), fauxAssistantMessage("BASH_DONE")]);
  await chat.submit("Print the scratch Bash marker"); await respond(true);
  await deadline(() => transcriptText(chat), text => text.includes("BASH_DONE"), "protected Bash settlement");
  assert.ok(chat.state.transcript.some(i => i.role === "tool" && i.toolName === "bash" && !i.isError && JSON.stringify(i.content).includes("NATIVE_BASH_MARKER")), "requires real OS sandbox prerequisites; never disable protection to make this pass");

  stage = "stale view rejection";
  const staleView = chat;
  const beforeStale = (await fetchSessionTrajectory(app.connection, chatId)).items.length;
  chat = await ChatSession.create(client, { name: "Other scratch view", model: { provider: provider.id, id: model.id } });
  await assert.rejects(async () => staleView.submit("Must not enter the detached conversation"));
  assert.equal((await fetchSessionTrajectory(app.connection, chatId)).items.length, beforeStale);
  await staleView.dispose(); await chat.dispose();
  chat = await ChatSession.open(client, chatId);

  stage = "stream, queue, reconnect and Stop";
  faux.setResponses([fauxAssistantMessage("STREAM_PARTIAL ".repeat(1000)), fauxAssistantMessage("QUEUED_DONE")]);
  await chat.submit("Stream a long scratch response");
  await deadline(() => transcriptText(chat), text => text.includes("STREAM_PARTIAL"), "stream delta");
  await chat.submit("Queued scratch follow-up");
  const pending = await deadline(() => chat.state.snapshot.pendingWork, items => items.some(i => i.kind === "message"), "native durable queue");
  const queued = pending.find(i => i.kind === "message"); assert.ok(queued);
  await editQueuedMessage(app.connection, chat.id, queued.id, { text: "Edited queued follow-up", expectedText: "Queued scratch follow-up" });
  // Dropping a presentation must not cancel accepted streaming work or duplicate inputs.
  await client.dispose(); client = await connect(app.connection); chat = await ChatSession.open(client, chatId);
  await deadline(() => chat.state.snapshot.pendingWork, items => items.some(i => i.id === queued.id), "queue after WebSocket reconnect");
  await chat.abort(); // real Stop, not a provider controller or second queue
  assert.ok(chat.state.snapshot.pendingWork.some(i => i.id === queued.id));
  await sendQueuedMessages(app.connection, chat.id, [queued.id]);
  await deadline(() => transcriptText(chat), text => text.includes("QUEUED_DONE"), "explicit queue send after Stop");
  await chat.dispose(); await client.dispose();
  client = await connect(app.connection); chat = await ChatSession.open(client, chatId);
  assert.ok(transcriptText(chat).includes("APPROVED_DONE"));
  await reloadApp(app.connection);
  assert.equal((await settings()).state.pluginMode, "disabled");
  assert.deepEqual((await settings()).state.plugins, []);
  await deadline(() => app.runtime.engine.inspect(context.BACKGROUND_CONTEXT), graph => graph.tasks.length === 0, "completed native task drain");
  const completed = chat.state.transcript;
  await chat.dispose(); await client.dispose(); client = undefined; chat = undefined;
  await app.close(); app = undefined;
  // Actual files are SQLite, not a facade or JSONL mirror.
  for (const file of [paths.databaseFile, paths.nativeConversationsFile]) {
    const db = new DatabaseSync(file, { readOnly: true });
    try { assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok"); } finally { db.close(); }
  }
  stage = "completed SQLite history reopen";
  app = await openPluginlessNativeApplication({ paths, scriptedProviders: [provider] });
  client = await connect(app.connection); chat = await ChatSession.open(client, chatId);
  assert.deepEqual(chat.state.transcript, completed, "completed native history survives full SQLite close/reopen");
  const trajectory = await fetchSessionTrajectory(app.connection, chatId);
  assert.deepEqual(trajectory.items, completed, "authenticated cold trajectory agrees with ChatClient");
  // Do NOT infer pending-approval recovery from this completed-history assertion.
} catch (error) {
  failures.push(error);
} finally {
  for (const close of [() => chat?.dispose(), () => client?.dispose(), () => app?.close(), () => rm(root, { recursive: true, force: true })]) {
    try { await close(); } catch (error) { failures.push(error); }
  }
}
if (failures.length) throw new AggregateError(failures, `Native scratch workflow failed during ${stage}; all owners were asked to close`);
process.stderr.write("pluginless native scratch workflow completed\n");
