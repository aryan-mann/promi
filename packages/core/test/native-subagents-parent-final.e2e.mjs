// UNRUN. Built application workflow; the only substitute is the model provider.
// Requires parent's openNativeApplication wiring described in integration.md.
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { context } from "@promi/runtime/native";
import { createAppPaths, openNativeApplication } from "../dist/native-bootstrap.mjs";
import {
  ChatClient, ChatSession, createWebSocketTransportFactory, updateModelProvider,
  selectModelProvider, fetchCoreStateSection, updateConfig, respondToInteraction, addTrustedDirectory,
} from "../dist/client.mjs";

for (const name of Object.keys(process.env)) {
  if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) {
    throw new Error("Run this workflow in a credential-free environment");
  }
}
const scratch = await realpath(await mkdtemp(join(tmpdir(), "promi-native-subagents-")));
process.env.HOME = scratch;
process.env.PI_OFFLINE = "1";
process.env.PROMI_MAIN_CHAT_GREETING = "0";
process.env.PROMI_PROFILE_HOME = join(scratch, "profile");
process.env.PROMI_SHARED_AGENTS_DIR = join(scratch, "agents");
const paths = createAppPaths();
const workspace = join(paths.workspaceDir, "worker");
await mkdir(workspace, { recursive: true });
await writeFile(join(workspace, "note.txt"), "ALLOWED_NOTE");
await writeFile(join(paths.workspaceDir, "outside.txt"), "OUTSIDE_CANARY");

async function until(read, predicate, label) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out: ${label}`);
}
function gate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}
function waitOrAbort(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("aborted"));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
const faux = fauxProvider({ tokensPerSecond: Infinity, models: [{ id: "faux-1", reasoning: true }, { id: "faux-alternate", reasoning: true }] });
let rootReply, childGate, childEntered = 0;
const childMessages = [];
const childRequests = [];
const plans = new Map();
// Provider callbacks receive TranscriptContext (not the public shorthand Context).
const isChildRequest = ctx => /promi_(?:worker|scout)_access/u.test(
  JSON.stringify(ctx.messages.filter(message => message.role === "system")),
);
// All scheduling, source guards, tool execution, persistence and transport are real.
// The provider routes scripted responses by the actual supplied system instructions.
const respond = async (ctx, options, _state, model) => {
  const child = isChildRequest(ctx);
  if (!child) {
    assert.ok(rootReply, "unexpected root model request");
    const response = rootReply; rootReply = undefined; return response;
  }
  childEntered++;
  if (childGate) await waitOrAbort(childGate.promise, options?.signal);
  const visible = JSON.stringify(ctx.messages);
  childMessages.push(visible);
  const lastUser = ctx.messages.findLastIndex(message => message.role === "user");
  const lastUserText = JSON.stringify(ctx.messages[lastUser]?.content ?? "");
  const toolResults = ctx.messages.slice(lastUser + 1).filter(message => message.role === "toolResult");
  childRequests.push({ model: model?.id, reasoning: options?.reasoning, text: lastUserText });
  if (/\bRESUME_JOB\b/u.test(lastUserText)) {
    assert.ok(visible.includes("CHILD_RETAINED_RESULT"), "actual resumed model context must contain the previous child's answer");
    return fauxAssistantMessage("RESUMED_WITH_TRANSCRIPT");
  }
  const planEntry = [...plans].sort(([a], [b]) => b.length - a.length).find(([tag]) => lastUserText.includes(tag));
  if (planEntry) {
    const [, plan] = planEntry;
    const step = plan.calls[toolResults.length];
    return step ? fauxAssistantMessage(fauxToolCall(step.name, step.args), { stopReason: "toolUse" }) : fauxAssistantMessage(plan.answer);
  }
  if (!toolResults.length) {
    if (visible.includes("SCOUT_WRITE_JOB")) return fauxAssistantMessage(fauxToolCall("promi_write", { path: "forbidden.txt", content: "MUST_NOT_EXIST" }), { stopReason: "toolUse" });
    if (visible.includes("WRITE_JOB")) return fauxAssistantMessage(fauxToolCall("promi_write", { path: "made.txt", content: "WORKER_OUTPUT" }), { stopReason: "toolUse" });
    return fauxAssistantMessage(fauxToolCall("promi_read", { path: visible.includes("ESCAPE_JOB") ? "../outside.txt" : "note.txt" }), { stopReason: "toolUse" });
  }
  return fauxAssistantMessage(visible.includes("STEERING_CANARY") ? "CHILD_STEERED_RESULT" : "CHILD_RETAINED_RESULT");
};
// A bounded provider-only script; no captured registration callbacks or Models double.
faux.setResponses(Array.from({ length: 300 }, () => respond));
let app, client, chat, serial = 0;
const failures = [];
async function open() {
  app = await openNativeApplication({ paths, scriptedProviders: [faux.provider] });

  client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
}
function toolRows(name) { return chat.state.transcript.filter(item => item.role === "tool" && item.toolName === name); }
async function call(name, args, approve = false) {
  const marker = `PARENT_DONE_${++serial}`;
  const callId = `root-${serial}`;
  rootReply = fauxAssistantMessage(fauxToolCall(name, args, { id: callId }), { stopReason: "toolUse" });
  // Supply the follow-up from the same provider, not a synthetic app acknowledgement.
  const previousRespond = respond;
  // The response factory consumes rootReply once. Queue the final answer only once
  // the actual tool result is committed; the provider can request it immediately.
  // A separate script factory wraps only the model boundary for this turn.
  faux.setResponses(Array.from({ length: 300 }, () => async (ctx, options, state, model) => {
    const isChild = isChildRequest(ctx);
    if (!isChild && !rootReply) return fauxAssistantMessage(marker);
    return previousRespond(ctx, options, state, model);
  }));
  await chat.submit(`Exercise ${name} ${serial}`);
  if (approve) {
    const envelope = await until(() => fetchCoreStateSection(app.connection, "activity"), value => value.state.interactions.some(i => i.kind === "confirm"), "temporary server approval");
    const request = envelope.state.interactions.find(i => i.kind === "confirm");
    await respondToInteraction(app.connection, { interactionId: request.id, kind: "confirm", confirmed: true });
  }
  try { await until(() => JSON.stringify(chat.state.transcript), text => text.includes(marker), marker); }
  catch (error) {
    // Scratch-only structural diagnostics: never dump prompts, tool arguments,
    // temporary caller tokens or private model/source material.
    const activity = await fetchCoreStateSection(app.connection, "activity");
    const snapshot = await app.runtime.engine.inspect(context.BACKGROUND_CONTEXT);
    console.error(JSON.stringify({ marker, tool: name,
      interactions: activity.state.interactions.map(i => ({ kind: i.kind, title: i.title })),
      tasks: snapshot.tasks.map(({ record, state }) => ({ kind: record.kind, status: record.state.status, runtimeState: state.kind, phase: record.state.checkpoint?.phase, used: record.modelOperation?.used })),
      recent: chat.state.transcript.slice(-12).map(i => ({ role: i.role, status: i.status, toolName: i.toolName, isError: i.isError })) }));
    throw error;
  }
  const row = toolRows(name).find(row => row.toolCallId === callId);
  assert.ok(row, `${name} must really execute the current native call`);
  return { error: row.isError, value: row.content.filter(block => block.type === "text").map(block => block.text).join("\n") };
}
async function value(name, args, approve = false) {
  const result = await call(name, args, approve);
  assert.ok(!result.error, `${name} failed: ${result.value}`);
  return JSON.parse(result.value);
}
async function result(id, drain = true) {
  const settled = await until(() => value("subagent_check_result", { id }), result => result.status === "done" || result.status === "unanswered", `child ${id} settled`);
  if (drain) await until(() => app.runtime.engine.inspect(context.BACKGROUND_CONTEXT), value => value.tasks.length === 0, "native child drain before workspace reuse");
  return settled;
}
async function launch(id, kind, task) { return value("subagent_call", { id, kind, task, workspace }); }
try {
  await open();
  await updateModelProvider(app.connection, faux.provider.id, { enabled: true, models: { "faux-1": true, "faux-alternate": true } });
  await selectModelProvider(app.connection, faux.provider.id, faux.models[0].id);
  chat = await ChatSession.create(client, { name: "Native children", model: { provider: faux.provider.id, id: faux.models[0].id } });
  const chatId = chat.id;
  const catalogue = await value("subagent_list", {});
  assert.deepEqual(catalogue.kinds.map(kind => kind.name).sort(), ["scout", "worker"]);

  const first = await launch("writer", "worker", "WRITE_JOB: write made.txt");
  assert.equal(first.authority, "native-v1");
  assert.equal((await result("writer")).answer, "CHILD_RETAINED_RESULT");
  assert.equal(await readFile(join(workspace, "made.txt"), "utf8"), "WORKER_OUTPUT");
  // Exact retry is DATA acknowledgement, never a second chat/model run.
  const requests = childEntered;
  const again = await launch("writer", "worker", "WRITE_JOB: write made.txt");
  assert.equal(again.child, first.child);
  assert.equal(childEntered, requests);
  assert.equal((await call("subagent_call", { id: "writer", kind: "worker", task: "different intent", workspace })).error, true);

  const resumed = await value("subagent_call", { id: "writer-resumed", subagent_type: "worker", prompt: "RESUME_JOB: continue from your own retained answer", description: "Continue worker", resume: "writer", run_in_background: true });
  assert.notEqual(resumed.child, first.child);
  assert.notEqual(resumed.anchor, first.anchor);
  assert.notEqual(resumed.grant.capabilities.receipt, first.grant.capabilities.receipt);
  assert.equal(resumed.grant.capabilities.resume.child, first.child);
  assert.deepEqual(resumed.grant.capabilities.roots, first.grant.capabilities.roots);
  assert.equal((await result("writer-resumed")).answer, "RESUMED_WITH_TRANSCRIPT");
  assert.equal((await call("subagent_call", { id: "widen-resume", kind: "worker", task: "Do not widen old roots", resume: "writer", trusted_directories: [{ path: paths.workspaceDir, mode: "read-write" }] })).error, true);

  await chat.setThinking("high");
  const inherited = await launch("inherited", "worker", "READ_JOB: inherit selected model/effort");
  assert.equal(inherited.grant.capabilities.model.modelId, "faux-1");
  assert.equal(inherited.grant.capabilities.thinkingLevel, "high");
  await result("inherited");
  const overridden = await value("subagent_call", { id: "overridden", kind: "worker", task: "READ_JOB: explicit model/effort/turns", workspace, model: `${faux.provider.id}/faux-alternate`, thinking: "low", max_turns: 5 });
  assert.equal(overridden.grant.capabilities.model.modelId, "faux-alternate");
  assert.equal(overridden.grant.capabilities.thinkingLevel, "low");
  assert.equal(overridden.grant.capabilities.maxTurns, 5);
  await result("overridden");
  assert.ok(childRequests.some(request => request.model === "faux-alternate" && request.reasoning === "low"), "actual child model request must use resolved override");

  plans.set("CREATED_JOB", { calls: [{ name: "promi_write", args: { path: "new.txt", content: "CREATED_WORKSPACE" } }], answer: "CREATED_DONE" });
  const created = await value("subagent_call", { id: "created", kind: "worker", task: "CREATED_JOB", workspace: { parent_directory: join(paths.workspaceDir, "allocations") } });
  await result("created");
  assert.equal(created.grant.cwd, join(paths.workspaceDir, "allocations", "created"));
  assert.equal(await readFile(join(created.grant.cwd, "new.txt"), "utf8"), "CREATED_WORKSPACE");
  const exact = await value("subagent_call", { id: "exact", kind: "worker", task: "CREATED_JOB", workspace: { exact_directory: join(paths.workspaceDir, "exact-new") } });
  await result("exact");
  assert.equal(await readFile(join(exact.grant.cwd, "new.txt"), "utf8"), "CREATED_WORKSPACE");

  plans.set("META_JOB", { calls: [{ name: "promi_file_info", args: { path: "note.txt" } }], answer: "META_DONE" });
  const metadata = await value("subagent_call", { id: "metadata", kind: "worker", task: "META_JOB", workspace, additional_tools: ["promi_file_info"] });
  assert.ok(metadata.grant.capabilities.tools.includes("promi_file_info"));
  await result("metadata");
  const metaHistory = await value("subagent_check_result", { agent_id: "metadata", verbose: true, wait: true, timeout: 1 });
  assert.ok(metaHistory.transcript.some(message => message.role === "toolResult" && message.toolName === "promi_file_info" && !message.isError && message.text.includes("note.txt")));
  assert.equal((await call("subagent_call", { id: "bad-addition", kind: "worker", task: "never launch", workspace, additional_tools: ["bash"] })).error, true);

  const external = join(scratch, "approved-sources");
  await mkdir(external); await writeFile(join(external, "source.txt"), "READ_ONLY_SOURCE");
  await addTrustedDirectory(app.connection, external, "read");
  plans.set("SOURCE_READ_JOB", { calls: [
    { name: "promi_read", args: { path: join(external, "source.txt") } },
    { name: "promi_write", args: { path: join(external, "denied.txt"), content: "MUST_NOT_EXIST" } },
  ], answer: "SOURCE_DONE" });
  await value("subagent_call", { id: "source-reader", kind: "worker", task: "SOURCE_READ_JOB", workspace, trusted_directories: [{ path: external, mode: "read" }] });
  await result("source-reader");
  await assert.rejects(access(join(external, "denied.txt")));
  const sourceHistory = await value("subagent_check_result", { id: "source-reader", verbose: true });
  assert.ok(sourceHistory.transcript.some(message => message.role === "toolResult" && message.toolName === "promi_read" && !message.isError && message.text.includes("READ_ONLY_SOURCE")));
  assert.ok(sourceHistory.transcript.some(message => message.role === "toolResult" && message.toolName === "promi_write" && message.isError));
  assert.equal((await call("subagent_call", { id: "file-grant", kind: "worker", task: "never launch", workspace, trusted_directories: [{ path: join(external, "source.txt"), mode: "read" }] })).error, true);

  plans.set("SEARCH_JOB", { calls: [{ name: "promi_find", args: { pattern: "*.txt", path: "." } }, { name: "promi_grep", args: { pattern: "ALLOWED_NOTE", path: "." } }], answer: "SEARCH_DONE" });
  childGate = gate();
  const scoutStart = childEntered;
  await value("subagent_call", { id: "parallel-scout-a", kind: "scout", task: "SEARCH_JOB", workspace });
  await value("subagent_call", { id: "parallel-scout-b", kind: "scout", task: "SEARCH_JOB", workspace });
  await until(() => childEntered, count => count >= scoutStart + 2, "concurrent Scouts on the same read-only root");
  childGate.release(); childGate = undefined;
  await result("parallel-scout-a"); await result("parallel-scout-b");
  const search = await value("subagent_check_result", { id: "parallel-scout-a", verbose: true });
  assert.ok(search.transcript.some(message => message.role === "toolResult" && message.toolName === "promi_grep" && !message.isError && message.text.includes("note.txt")));

  await launch("scout", "scout", "SCOUT_WRITE_JOB: attempt a write");
  await result("scout");
  await assert.rejects(access(join(workspace, "forbidden.txt")));
  await launch("escape", "worker", "ESCAPE_JOB: read outside selected root");
  await result("escape");
  assert.equal(await readFile(join(paths.workspaceDir, "outside.txt"), "utf8"), "OUTSIDE_CANARY");
  assert.ok(!childMessages.some(text => text.includes("OUTSIDE_CANARY")), "denied read must never enter the child's model context");

  // Hold only the provider. Steering still passes through an ordinary real parent
  // ToolTask into child.submit(whenBusy: steer, whenIdle: reject).
  childGate = gate();
  const priorEntries = childEntered;
  await launch("steered", "worker", "READ_JOB: inspect note.txt");
  await until(() => childEntered, n => n > priorEntries, "child physical model request");
  await value("subagent_steer", { id: "steered", text: "STEERING_CANARY: use the new direction" });
  childGate.release(); childGate = undefined;
  assert.equal((await result("steered")).answer, "CHILD_STEERED_RESULT");
  assert.equal((await call("subagent_steer", { id: "steered", text: "idle must not restart" })).error, true);

  childGate = gate();
  const beforeCancel = childEntered;
  await launch("stopped", "worker", "READ_JOB: wait for cancellation");
  await until(() => childEntered, n => n > beforeCancel, "cancellable native child");
  await value("subagent_stop", { id: "stopped" });
  childGate.release(); childGate = undefined;
  assert.equal((await result("stopped")).status, "unanswered");
  // Real shared MCP process, started only after the existing protection setting
  // and an actual renderer confirmation permit it. No registry test double.
  const dataRoot = join(paths.workspaceDir, "temporary-data"), alpha = join(dataRoot, "alpha"), beta = join(dataRoot, "beta");
  await mkdir(alpha, { recursive: true }); await mkdir(beta, { recursive: true });
  await writeFile(join(alpha, "value.txt"), "ALPHA_VALUE"); await writeFile(join(beta, "value.txt"), "BETA_VALUE");
  const serverFile = fileURLToPath(new URL("./fixtures/native-temporary-grants-server.mjs", import.meta.url));
  // Use the documented trusted-PATH interpreter mode, not repeated hashing of
  // the 117 MiB runtime binary at every source assertion. The fixture is still pinned.
  const startServer = { op: "start", name: "grants", command: ["node", serverFile, dataRoot] };
  const discovery = await call("tool_search", { query: "temporary_tools", limit: 1 });
  assert.ok(!discovery.error);
  assert.equal((await call("temporary_tools", startServer)).error, true, "sandbox-on must refuse spawning a server");
  await updateConfig(app.connection, { sandbox: { enabled: false } });
  const started = await value("temporary_tools", startServer, true);
  assert.ok(started.server.pinnedFiles.includes(serverFile), "actual temporary server source remains byte-pinned");
  const ledgerFile = join(dirname(started.server.logFile), "state", "ledger.jsonl");
  const ledger = async () => (await readFile(ledgerFile, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  plans.set("TEMP_A_JOB", { calls: [
    { name: "temporary_tools", args: { op: "call", name: "grants", tool: "whoami", config: { note: "alpha" } } },
    { name: "temporary_tools", args: { op: "call", name: "grants", tool: "read", config: { path: "value.txt" } } },
    { name: "temporary_tools", args: { op: "call", name: "grants", tool: "read", config: { path: join(beta, "value.txt") } } },
    { name: "temporary_tools", args: { op: "start", name: "escape", command: [process.execPath, serverFile, dataRoot] } },
  ], answer: "TEMP_A_DONE" });
  plans.set("TEMP_B_JOB", { calls: [
    { name: "temporary_tools", args: { op: "call", name: "grants", tool: "whoami", config: { note: "beta" } } },
    { name: "temporary_tools", args: { op: "call", name: "grants", tool: "read", config: { path: "value.txt" } } },
  ], answer: "TEMP_B_DONE" });
  const tempA = await value("subagent_call", { id: "temp-a", kind: "worker", task: "TEMP_A_JOB", workspace: { parent_directory: join(paths.workspaceDir, "temporary-workers") }, temporary_tools: [{ name: "grants", config: { root: alpha } }] });
  const tempB = await value("subagent_call", { id: "temp-b", kind: "worker", task: "TEMP_B_JOB", workspace: { parent_directory: join(paths.workspaceDir, "temporary-workers") }, temporary_tools: [{ name: "grants", config: { root: beta } }] });
  assert.notEqual(tempA.child, tempB.child);
  await result("temp-a", false); await result("temp-b");
  const alphaHistory = await value("subagent_check_result", { id: "temp-a", verbose: true });
  const betaHistory = await value("subagent_check_result", { id: "temp-b", verbose: true });
  assert.ok(JSON.stringify(alphaHistory.transcript).includes("ALPHA_VALUE"));
  assert.ok(!JSON.stringify(alphaHistory.transcript).includes("BETA_VALUE"));
  assert.ok(JSON.stringify(betaHistory.transcript).includes("BETA_VALUE"));
  assert.ok(alphaHistory.transcript.filter(message => message.role === "toolResult" && message.isError).length >= 2, "cross-root call and child-side start must be denied by the actual pipeline");
  const events = await ledger(), whoA = events.find(event => event.event === "whoami" && event.caller_id === "temp-a"), whoB = events.find(event => event.event === "whoami" && event.caller_id === "temp-b");
  assert.ok(whoA && whoB);
  assert.equal(whoA.grant_config.root, alpha); assert.equal(whoB.grant_config.root, beta);
  assert.notEqual(whoA.token_digest, whoB.token_digest, "two children require independent real caller tokens");
  assert.equal(events.filter(event => event.event === "read" && event.caller_id === "temp-a").length, 1, "server must not perform the denied cross-root read");
  assert.equal((await call("subagent_call", { id: "bad-config", kind: "worker", task: "never launch", workspace: { exact_directory: join(paths.workspaceDir, "bad-config") }, temporary_tools: [{ name: "grants", config: { root: scratch } }] })).error, true, "server config validation must fail before child allocation/success");
  plans.set("TEMP_HOLD_JOB", { calls: [{ name: "temporary_tools", args: { op: "call", name: "grants", tool: "hold", config: {} } }], answer: "MUST_NOT_FINISH_HOLD" });
  await value("subagent_call", { id: "temp-held", kind: "worker", task: "TEMP_HOLD_JOB", workspace: { exact_directory: join(paths.workspaceDir, "held-worker") }, temporary_tools: [{ name: "grants", config: { root: alpha } }] });
  await until(ledger, events => events.some(event => event.event === "hold-start" && event.caller_id === "temp-held"), "actual server-side pending child call");
  await value("subagent_stop", { id: "temp-held" });
  assert.equal((await result("temp-held")).status, "unanswered");
  await until(ledger, events => events.some(event => event.event === "hold-cancelled" && event.caller_id === "temp-held"), "server observes child cancellation/session release");
  assert.ok(!(await ledger()).some(event => event.event === "hold-finished" && event.caller_id === "temp-held"));
  const activity = await fetchCoreStateSection(app.connection, "activity");
  assert.equal(activity.state.interactions.length, 0, "children cannot acquire dialogs");
  await until(() => app.runtime.engine.inspect(context.BACKGROUND_CONTEXT), value => value.tasks.length === 0, "native ownership drain");
  await chat.dispose(); chat = undefined; await client.dispose(); client = undefined; await app.close(); app = undefined;
  for (const file of [paths.databaseFile, paths.nativeConversationsFile]) {
    const db = new DatabaseSync(file, { readOnly: true });
    try { assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok"); } finally { db.close(); }
  }
  await open();
  chat = await ChatSession.open(client, chatId);
  const count = childEntered;
  assert.equal((await value("subagent_check_result", { id: "writer" })).answer, "CHILD_RETAINED_RESULT");
  assert.equal(childEntered, count, "restart result collection must never renew a child's inference authority");
  plans.set("TEMP_A_RESUME_JOB", { calls: [{ name: "temporary_tools", args: { op: "call", name: "grants", tool: "whoami", config: { note: "resumed" } } }], answer: "TEMP_RESUMED_DONE" });
  const tempResume = await value("subagent_call", { id: "temp-a-resumed", kind: "worker", task: "TEMP_A_RESUME_JOB", resume: "temp-a" });
  assert.notEqual(tempResume.child, tempA.child);
  assert.equal(tempResume.grant.capabilities.resume.child, tempA.child);
  assert.deepEqual(tempResume.grant.capabilities.temporaryTools, tempA.grant.capabilities.temporaryTools, "full restart resume must preserve exact immutable server/config/version grants");
  assert.deepEqual(tempResume.grant.capabilities.roots, tempA.grant.capabilities.roots);
  assert.equal((await result("temp-a-resumed")).answer, "TEMP_RESUMED_DONE");
  const resumedEvents = await ledger(), resumedWho = resumedEvents.find(event => event.event === "whoami" && event.caller_id === "temp-a-resumed");
  assert.ok(resumedWho);
  assert.equal(resumedWho.grant_config.root, alpha);
  assert.notEqual(resumedWho.token_digest, whoA.token_digest, "restart resume mints a new session token rather than restoring a stale one");
  assert.ok(resumedEvents.filter(event => event.event === "start").length >= 2, "full application close/reopen must restart the actual approved server");
  assert.equal((await value("subagent_check_result", { id: "temp-a" })).answer, "TEMP_A_DONE");
} catch (error) { failures.push(error); }
finally {
  childGate?.release();
  for (const close of [() => chat?.dispose(), () => client?.dispose(), () => app?.close(), () => rm(scratch, { recursive: true, force: true })]) {
    try { await close(); } catch (error) { failures.push(error); }
  }
}
if (failures.length) throw new AggregateError(failures, "Native subagent app workflow failed");
process.stderr.write("native subagent scratch workflow completed\n");
