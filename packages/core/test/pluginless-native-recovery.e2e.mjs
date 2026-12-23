// Built-app scratch acceptance for supported file recovery and safe command refusal.
// Only the native model provider is synthetic. No UI launcher or live profile.
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { context } from "@promi/runtime/native";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { createAppPaths, openPluginlessNativeApplication } from "../dist/native-bootstrap.mjs";
import { ChatClient, ChatSession, createWebSocketTransportFactory, fetchCoreStateSection,
  updateModelProvider, selectModelProvider, updateSecurityPolicies, respondToInteraction } from "../dist/client.mjs";

for (const name of Object.keys(process.env)) {
  if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Use a credential-free test environment");
}
const deadline = async (read, predicate, label) => {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const value = await read(); if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out: ${label}`);
};
const connect = connection => ChatClient.connect({ serverId: connection.serverId, transport: createWebSocketTransportFactory(connection) });
const failures = [];
let stage = "initialize";
for (const scenario of [{ toolName: "write", allow: false }, { toolName: "write", allow: true }, { toolName: "bash", unsupported: true }]) {
  const { toolName, allow } = scenario;
  const root = await realpath(await mkdtemp(join(tmpdir(), "promi-native-cold-app-")));
  process.env.HOME = root;
  process.env.PI_OFFLINE = "1";
  process.env.PROMI_PROFILE_HOME = join(root, "profile");
  process.env.PROMI_SHARED_AGENTS_DIR = join(root, "agents");
  const paths = createAppPaths(), faux = fauxProvider({ tokensPerSecond: Infinity });
  const provider = faux.provider, model = provider.getModels()[0];
  assert.ok(model);
  let app, client, chat;
  const activity = () => fetchCoreStateSection(app.connection, "activity");
  const confirmation = async () => (await deadline(activity,
    envelope => envelope.state.interactions.some(i => i.kind === "confirm"), "genuine confirmation")).state.interactions.find(i => i.kind === "confirm");
  try {
    stage = `initial native ${toolName} ${allow ? "allow" : "deny/refuse"} setup`;
    app = await openPluginlessNativeApplication({ paths, scriptedProviders: [provider] });
    await updateModelProvider(app.connection, provider.id, { enabled: true });
    await selectModelProvider(app.connection, provider.id, model.id);
    const settings = (await fetchCoreStateSection(app.connection, "settings")).state;
    const security = settings.security.policies;
    await updateSecurityPolicies(app.connection, { revision: security.revision, judge: security.judge, seeded: security.seeded,
      activePolicyIds: [...security.activePolicyIds, "cold-scratch"],
      policies: [...security.policies, { id: "cold-scratch", name: "Real scratch write confirmation", rules: [{ id: "cold-write", tools: [toolName], effect: "ask", when: true }] }],
    });
    client = await connect(app.connection);
    chat = await ChatSession.create(client, { name: "Cold native scratch", model: { provider: provider.id, id: model.id } });
    const chatId = chat.id, target = join(paths.workspaceDir, "cold-result.txt");
    const arguments_ = toolName === "write" ? { path: target, content: "COLD_APPROVED_FILE" }
      : { usage: "Write a scratch refusal marker", command: `printf COLD_MUST_NOT_RUN > ${JSON.stringify(target)}` };
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall(toolName, arguments_), { stopReason: "toolUse" }),
      fauxAssistantMessage("COLD_DECISION_SETTLED"), fauxAssistantMessage("COLD_QUEUE_SETTLED"),
    ]);
    await chat.submit("Request the scratch write, but wait for my actual approval");
    const oldDialog = await confirmation(); assert.ok(oldDialog);
    const original = (await app.runtime.pendingPermissions(chatId)).find(i => i.tool === toolName && i.status === "pending");
    assert.equal(original?.attempt?.semantics, 2);
    assert.ok(original);
    const caller = await app.runtime.engine.getTask(original.taskId, context.BACKGROUND_CONTEXT);
    assert.ok(caller); assert.deepEqual(caller.modelOperation, { used: false });
    await assert.rejects(access(target));
    await chat.submit("Accepted queued follow-up must survive the full close");
    const pending = await deadline(() => chat.state.snapshot.pendingWork, items => items.some(i => i.kind === "message"), "accepted native queued draft");
    const queued = pending.find(i => i.kind === "message"); assert.ok(queued);
    stage = "close every actual app owner while native consent is pending";
    await chat.dispose(); chat = undefined;
    await client.dispose(); client = undefined;
    await app.close(); app = undefined;
    for (const file of [paths.databaseFile, paths.nativeConversationsFile]) {
      const db = new DatabaseSync(file, { readOnly: true });
      try { assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok"); } finally { db.close(); }
    }
    stage = "reopen actual native stores and authenticate the SAME pending core action";
    app = await openPluginlessNativeApplication({ paths, scriptedProviders: [provider] });
    client = await connect(app.connection); chat = await ChatSession.open(client, chatId);
    if (scenario.unsupported) {
      stage = "unsupported pending command refuses without effect or queue loss";
      await deadline(() => JSON.stringify(chat.state.transcript), text => text.includes("COLD_QUEUE_SETTLED"), "native continuation after explicit recovery refusal");
      await assert.rejects(access(target));
      assert.equal((await activity()).state.interactions.some(i => i.kind === "confirm"), false);
      await assert.rejects(respondToInteraction(app.connection, { interactionId: oldDialog.id, kind: "confirm", confirmed: true }));
      const refused = await app.runtime.engine.getTask(original.taskId, context.BACKGROUND_CONTEXT);
      assert.deepEqual(refused?.input, caller.input);
      assert.deepEqual(refused?.modelOperation, { used: false });
      assert.equal(refused?.state.status, "terminal");
      assert.equal(refused?.state.outcome.status, "aborted");
      assert.equal(app.runtime.permissionActionable(original), false);
      assert.equal(chat.state.transcript.filter(i => i.role === "user" && JSON.stringify(i.content).includes("Accepted queued follow-up")).length, 1);
      assert.equal(chat.state.snapshot.pendingWork.some(i => i.id === queued.id), false);
      continue;
    }
    const freshDialog = await confirmation(); assert.ok(freshDialog);
    assert.equal(freshDialog.title, "Revalidate the original action?");
    assert.notEqual(freshDialog.id, oldDialog.id);
    const successor = (await app.runtime.pendingPermissions(chatId)).find(i => i.tool === "write" && i.status === "pending");
    assert.ok(successor); assert.notEqual(successor.id, original.id);
    assert.equal(successor.taskId, original.taskId);
    assert.equal(successor.attempt?.original, original.id);
    assert.ok(successor.attempt.sequence > original.attempt.sequence);
    const exact = JSON.parse(freshDialog.message.split("\n").at(-1));
    assert.equal(exact.name, "write"); assert.deepEqual(exact.arguments, arguments_);
    assert.equal(exact.executionCwd, paths.workspaceDir);
    assert.ok(Buffer.byteLength(successor.attempt.preview, "utf8") <= 8192);
    const reopened = await app.runtime.engine.getTask(original.taskId, context.BACKGROUND_CONTEXT);
    assert.deepEqual(reopened?.input, caller.input);
    assert.deepEqual(reopened?.modelOperation, { used: false });
    assert.ok(chat.state.snapshot.pendingWork.some(i => i.id === queued.id), "accepted draft must not be withdrawn by startup");
    await assert.rejects(respondToInteraction(app.connection, { interactionId: oldDialog.id, kind: "confirm", confirmed: true }));
    await assert.rejects(access(target));
    stage = `authenticated fresh ${allow ? "allow" : "deny"} and native queue continuation`;
    await respondToInteraction(app.connection, { interactionId: freshDialog.id, kind: "confirm", confirmed: allow });
    await deadline(() => JSON.stringify(chat.state.transcript), text => text.includes("COLD_QUEUE_SETTLED"), "original action plus accepted queued continuation");
    if (allow) assert.equal(await readFile(target, "utf8"), arguments_.content);
    else await assert.rejects(access(target));
    assert.equal(chat.state.snapshot.pendingWork.some(i => i.id === queued.id), false);
    const final = (await app.runtime.pendingPermissions(chatId)).find(i => i.id === successor.id);
    assert.equal(final?.status, allow ? "allow" : "deny");
    const sourceMessages = chat.state.transcript.filter(i => i.role === "user" && JSON.stringify(i.content).includes("Accepted queued follow-up"));
    assert.equal(sourceMessages.length, 1, "never manufacture a new request as recovery");
  } catch (error) { failures.push(new Error(`Cold app failed during ${stage}`, { cause: error })); }
  finally {
    for (const close of [() => chat?.dispose(), () => client?.dispose(), () => app?.close(), () => rm(root, { recursive: true, force: true })]) {
      try { await close(); } catch (error) { failures.push(error); }
    }
  }
}
if (failures.length) throw new AggregateError(failures, "Native cold-core app acceptance failed; all owners asked to close");
process.stderr.write("native cold file approve/deny, command refusal and queue-preserving app reopen completed\n");
