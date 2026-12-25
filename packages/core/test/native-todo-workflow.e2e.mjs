// UNRUN. Actual built normal application -> authenticated Settings/Chord/page HTTP ->
// native source loader -> permission guard -> Todo host metadata -> real scratch SQLite.
// The MODEL PROVIDER is the only substitute. This deliberately fails if bootstrap wiring
// is absent; it does not accept a registry fixture or the restricted pluginless entry.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, access, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, AssistantMessageEventStream } from "@promi/runtime/models";
import { createAppPaths, openNativeApplication } from "../dist/native-bootstrap.mjs";
import { ChatClient, ChatSession, createWebSocketTransportFactory, fetchCoreStateSection,
  updateModelProvider, selectModelProvider, updatePlugin, reloadApp, respondToInteraction,
  updateSecurityPolicies, readPluginPagePermission, openPluginPage, callPluginPageTools,
  revokePluginPageApproval, listCommands, listCommandCompletions, fetchSessionTrajectory,
  getComposerAutocomplete, listComposerSuggestions, completeComposerSuggestion, updateSkill } from "../dist/client.mjs";
for (const name of Object.keys(process.env)) if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Run in a credential-free environment");
const root = await realpath(await mkdtemp(join(tmpdir(), "promi-native-todo-app-")));
process.env.HOME = root; process.env.PI_OFFLINE = "1";
process.env.PROMI_PROFILE_HOME = join(root, "profile"); process.env.PROMI_SHARED_AGENTS_DIR = join(root, "shared");
process.env.PROMI_RUNTIME_REGISTRY_DIR = join(root, "registry");
const paths = createAppPaths();
// Real user-owned resource inputs in the scratch shared directory, not a loader substitute.
const skillRoot = join(paths.sharedSkillsDir, "workflow");
await mkdir(skillRoot, { recursive: true });
await writeFile(join(skillRoot, "SKILL.md"), "---\nname: workflow\ndescription: Native resource workflow\n---\nRead reference.md for the workflow evidence.");
await writeFile(join(skillRoot, "reference.md"), "ACTUAL_NATIVE_RESOURCE_DATA");
await mkdir(paths.sharedPromptsDir, { recursive: true });
const templateFile = join(paths.sharedPromptsDir, "workflow-template.md");
await writeFile(templateFile, "---\ndescription: Native template expansion workflow\n---\nTEMPLATE_BODY $1 $ARGUMENTS");
const faux = fauxProvider({ tokensPerSecond: Infinity }), model = faux.getModel();
// The native synthetic estimator omits the declared billing provenance field. Keep the
// model-only substitute wire-valid, as in native-browser-opening.e2e.mjs.
const withProvenance = stream => (model, transcript, options) => {
  const source = stream(model, transcript, options), output = new AssistantMessageEventStream();
  void (async () => { for await (const event of source) { const next = structuredClone(event);
    for (const message of [next.partial, next.message, next.error]) if (message?.usage?.cost) message.usage.cost.totalFromProvider = false;
    output.push(next);
  } output.end(); })(); return output;
};
const provider = { ...faux.provider, stream: withProvenance(faux.provider.stream), streamSimple: withProvenance(faux.provider.streamSimple) };
let app, client, otherClient, chat, other;
async function until(read, predicate, label) {
  const end = Date.now() + 30000;
  while (Date.now() < end) { const value = await read(); if (predicate(value)) return value; await new Promise(r => setTimeout(r, 15)); }
  throw new Error(`Timed out: ${label}`);
}
const section = name => fetchCoreStateSection(app.connection, name);
const todo = async () => (await section("settings")).state.plugins.find(p => p.id === "todo-board");
async function confirm(confirmed, predicate = () => true) {
  const activity = await until(() => section("activity"), e => e.state.interactions.some(i => i.kind === "confirm" && predicate(i)), "real host approval");
  const request = activity.state.interactions.find(i => i.kind === "confirm" && predicate(i)); assert.ok(request);
  await respondToInteraction(app.connection, { interactionId: request.id, kind: "confirm", confirmed });
}
const file = join(paths.stateDir, "todo.sqlite");
function cards() { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare("SELECT title, connections FROM cards ORDER BY id").all().map(r => ({ title: r.title, connections: JSON.parse(r.connections) })); } finally { db.close(); } }
async function turn(code, marker) {
  faux.setResponses([fauxAssistantMessage(fauxToolCall("codemode", { code }), { stopReason: "toolUse" }), fauxAssistantMessage(marker)]);
  await chat.submit(`Execute the requested Todo workflow: ${marker}`);
}
async function settled(marker) {
  await until(() => chat.state.transcript, items => items.some(item => item.role === "assistant" && item.status === "complete" && item.content.some(part => part.type === "text" && part.text.includes(marker))), marker);
  // Observe through the real public transcript; no constructed assistant/tool task enters storage.
  const failures = chat.state.transcript.filter(i => i.role === "toolResult" && i.isError);
  return failures;
}
try {
  app = await openNativeApplication({ paths, scriptedProviders: [provider] });
  assert.equal((await fetch(`${app.connection.httpOrigin}/health`)).status, 401);

  assert.equal((await todo())?.enabled, false); await assert.rejects(access(file));
  await updateModelProvider(app.connection, provider.id, { enabled: true });
  await selectModelProvider(app.connection, provider.id, model.id);
  client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
  chat = await ChatSession.create(client, { name: "Real native Todo workflow", model: { provider: provider.id, id: model.id } });
  // Each real client owns one active attachment; creating another on the same
  // client correctly detaches its first view. Use an independent real connection.
  otherClient = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
  other = await ChatSession.create(otherClient, { name: "Wrong page owner", model: { provider: provider.id, id: model.id } });
  // Todo board ships with Promi, and turning it on in Settings is the approval: no code prompt.
  await updatePlugin(app.connection, "todo-board", { preference: "enabled" });
  await reloadApp(app.connection);
  assert.equal((await todo()).enabled, true); await assert.rejects(access(file));
  assert.ok((await listCommands(app.connection, chat.id)).some(c => c.source === "prompt"), "Bundled ordinary native templates must be wired");
  assert.deepEqual(await listCommandCompletions(app.connection, chat.id, "display", "s"), [{ value: "simple", label: "simple" }]);
  assert.ok((await listCommands(app.connection, chat.id)).some(c => c.name === "skill:workflow"));
  // Actual authenticated command/completion/dispatch endpoints, not catalogue-only fixtures.
  const trajectoryBefore = await fetchSessionTrajectory(app.connection, chat.id);
  assert.ok((await getComposerAutocomplete(app.connection, chat.id)).triggerCharacters.includes("/"));
  const draft = "/workflow-tem";
  const suggestions = await listComposerSuggestions(app.connection, chat.id, { text: draft, cursor: draft.length });
  const item = suggestions.items.find(i => i.value === "/workflow-template"); assert.ok(item);
  const insertion = await completeComposerSuggestion(app.connection, chat.id, { text: draft, cursor: draft.length, prefix: suggestions.prefix, generation: suggestions.generation, item });
  assert.deepEqual(insertion, { text: "/workflow-template ", cursor: "/workflow-template ".length });
  await assert.rejects(completeComposerSuggestion(app.connection, chat.id, { text: draft, cursor: draft.length, prefix: suggestions.prefix, generation: suggestions.generation, item: { value: "/reload", label: "/reload" } }));
  assert.deepEqual(await fetchSessionTrajectory(app.connection, chat.id), trajectoryBefore, "Completion must not execute or append a message");
  faux.setResponses([fauxAssistantMessage("TEMPLATE_EXPANDED_DONE")]);
  const picks = '<promi:picks>\n[{"source":"draft.md","location":"line 5","text":"$1","comment":"check this"}]\n</promi:picks>';
  const attached = '<promi:attachment name="draft.txt" kind="text" size="5" untrusted="true">\na   b\n</promi:attachment>';
  const context = `\n\n${picks}\n\n${attached}`;
  await chat.submit(`${insertion.text}"quoted topic"${context}`); await settled("TEMPLATE_EXPANDED_DONE");
  const templateTrajectory = await fetchSessionTrajectory(app.connection, chat.id);
  const admitted = templateTrajectory.items.findLast(i => i.role === "user")?.content.find(c => c.type === "text")?.text;
  const start = '<promi:prompt name="workflow-template">', end = `</promi:prompt>${context}`;
  assert.ok(admitted?.startsWith(start) && admitted.endsWith(end), "Admit template and unchanged standalone context together");
  assert.deepEqual(JSON.parse(admitted.slice(start.length, -end.length)), { prompt: "TEMPLATE_BODY quoted topic quoted topic", note: '"quoted topic"' });
  const skillDraft = "/skill:work";
  const skillSuggestions = await listComposerSuggestions(app.connection, chat.id, { text: skillDraft, cursor: skillDraft.length });
  const skillItem = skillSuggestions.items.find(i => i.value === "/skill:workflow"); assert.ok(skillItem);
  const skillInsertion = await completeComposerSuggestion(app.connection, chat.id, { text: skillDraft, cursor: skillDraft.length, prefix: skillSuggestions.prefix, generation: skillSuggestions.generation, item: skillItem });
  faux.setResponses([fauxAssistantMessage("SKILL_EXPANDED_DONE")]);
  await chat.submit(`${skillInsertion.text}explicit workflow`); await settled("SKILL_EXPANDED_DONE");
  const skillTrajectory = await fetchSessionTrajectory(app.connection, chat.id);
  assert.ok(skillTrajectory.items.some(i => i.role === "user" && i.content.some(c => c.type === "text" && c.text.includes('<promi:skill name="workflow"') && c.text.includes("Read reference.md") && c.text.includes("explicit workflow"))), "Actual admitted skill expansion must preserve instructions and arguments");
  const originalSkill = await readFile(join(skillRoot, "SKILL.md"), "utf8");
  await assert.rejects(updateSkill(app.connection, "workflow", { enabled: false }));
  assert.equal(await readFile(join(skillRoot, "SKILL.md"), "utf8"), originalSkill, "Shared skill Settings refusal must preserve bytes");
  await writeFile(templateFile, "---\ndescription: Changed native template\n---\nNEW_TEMPLATE $1"); await reloadApp(app.connection);
  await assert.rejects(completeComposerSuggestion(app.connection, chat.id, { text: draft, cursor: draft.length, prefix: suggestions.prefix, generation: suggestions.generation, item }));
  await turn(`console.log(await tools.read_resource({path:${JSON.stringify(join(skillRoot, "reference.md"))}}));`, "RESOURCE_READ_DONE");
  await settled("RESOURCE_READ_DONE");
  const resourceTranscript = JSON.stringify(chat.state.transcript);
  assert.ok(resourceTranscript.includes("ACTUAL_NATIVE_RESOURCE_DATA"), `Actual native resource tool must read the real contained reference: ${resourceTranscript.slice(-12000)}`);
  const security = (await section("settings")).state.security.policies;
  await updateSecurityPolicies(app.connection, { revision: security.revision, activePolicyIds: [...security.activePolicyIds, "todo-confirm"], judge: security.judge, seeded: security.seeded,
    policies: [...security.policies, { id: "todo-confirm", name: "Confirm Todo writes", rules: [{ id: "ask-add", tools: ["todo_board_add"], effect: "ask", when: true }] }] });
  // Genuine model -> codemode -> nested native Todo call -> actual policy confirmation.
  await turn('console.log(await tools.todo_board_add({title:"model card"}));', "MODEL_TODO_DONE");
  await confirm(true, () => true); await settled("MODEL_TODO_DONE");
  assert.deepEqual(cards(), [{ title: "model card", connections: [{ kind: "chat", chatId: chat.id }] }]);
  // A second call denied through the SAME guard must not mutate SQLite.
  await turn('console.log(await tools.todo_board_add({title:"denied card"}));', "DENIED_TODO_DONE");
  await confirm(false); await settled("DENIED_TODO_DONE"); assert.equal(cards().length, 1);
  const permission = await readPluginPagePermission(app.connection, "todo-board", "panel");
  await assert.rejects(openPluginPage(app.connection, chat.id, "todo-board", "panel", { fingerprint: permission.fingerprint }));
  const page = await openPluginPage(app.connection, chat.id, "todo-board", "panel", { fingerprint: permission.fingerprint, decision: "remember" });
  // Exercise the actual single-use page response and inserted tools bridge, without a browser mock.
  const document = await fetch(`${app.connection.httpOrigin}${page.path}`); assert.equal(document.status, 200);
  const html = await document.text(); assert.ok(html.includes("promi:tools.call")); assert.ok(document.headers.get("content-security-policy")?.includes("sandbox allow-scripts"));
  assert.notEqual((await fetch(`${app.connection.httpOrigin}${page.path}`)).status, 200);
  await assert.rejects(callPluginPageTools(app.connection, other.id, page.accessToken, [{ name: "todo_board_list", arguments: {} }]));
  await assert.rejects(callPluginPageTools(app.connection, chat.id, "x".repeat(43), [{ name: "todo_board_list", arguments: {} }]));
  await assert.rejects(callPluginPageTools(app.connection, chat.id, page.accessToken, [{ name: "write", arguments: { path: join(root, "must-not-exist"), content: "no" } }]));
  const pageWrite = callPluginPageTools(app.connection, chat.id, page.accessToken, [{ name: "todo_board_add", arguments: { title: "page card" } }]);
  await confirm(true); const results = await pageWrite; assert.equal(results[0]?.isError, false);
  assert.deepEqual(cards(), [{ title: "model card", connections: [{ kind: "chat", chatId: chat.id }] }, { title: "page card", connections: [] }]);
  // Remembered approval revocation invalidates a live bridge, not just its Settings row.
  await revokePluginPageApproval(app.connection, permission.fingerprint);
  await assert.rejects(callPluginPageTools(app.connection, chat.id, page.accessToken, [{ name: "todo_board_list", arguments: {} }]));
  const freshPermission = await readPluginPagePermission(app.connection, "todo-board", "panel");
  const stale = await openPluginPage(app.connection, chat.id, "todo-board", "panel", { fingerprint: freshPermission.fingerprint, decision: "once" });
  await updatePlugin(app.connection, "todo-board", { preference: "disabled" }); await reloadApp(app.connection);
  assert.equal((await todo()).enabled, false);
  await assert.rejects(callPluginPageTools(app.connection, chat.id, stale.accessToken, [{ name: "todo_board_add", arguments: { title: "stale" } }]));
  assert.equal(cards().length, 2);
  // Source A -> disabled -> A must not revive old tokens, even with identical code bytes.
  await updatePlugin(app.connection, "todo-board", { preference: "enabled" }); await reloadApp(app.connection);
  await assert.rejects(callPluginPageTools(app.connection, chat.id, stale.accessToken, [{ name: "todo_board_list", arguments: {} }]));
  assert.equal(cards().length, 2);
  await chat.dispose(); chat = undefined; await other.dispose(); other = undefined; await otherClient.dispose(); otherClient = undefined; await client.dispose(); client = undefined;
  await app.close(); app = undefined;
  assert.equal(cards().length, 2, "Actual Todo SQLite survives app shutdown");
} finally {
  await chat?.dispose(); await other?.dispose(); await otherClient?.dispose(); await client?.dispose(); await app?.close(); await rm(root, { recursive: true, force: true });
}
process.stderr.write("Built native Todo Settings/consent/model/SQLite/page/disable workflow completed\n");
