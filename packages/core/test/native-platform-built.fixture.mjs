// UNRUN. Built application only. Scripted provider is the sole application substitute.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, AssistantMessageEventStream } from "@promi/runtime/models";
import { context } from "@promi/runtime/native";
import { createAppPaths, openNativeApplication } from "../dist/native-bootstrap.mjs";
import { ChatClient, ChatSession, createWebSocketTransportFactory, fetchCoreStateSection,
  updateModelProvider, selectModelProvider } from "../dist/client.mjs";
export const bg = context.BACKGROUND_CONTEXT;
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function eventually(read, predicate, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  for (;;) { const value = await read(); if (predicate(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`); await sleep(30); }
}
export async function builtPlatform(options = {}) {
  for (const name of Object.keys(process.env)) if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Credential-free environment required");
  const root = await realpath(await mkdtemp(join(tmpdir(), "promi-platform-built-")));
  const previousHome = process.env.HOME; process.env.HOME = root; process.env.PI_OFFLINE = "1";
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_SHARED_AGENTS_DIR: join(root, "shared"), PROMI_RUNTIME_REGISTRY_DIR: join(root, "registry") } });
  const faux = fauxProvider({ tokensPerSecond: Infinity }); let app, client, serial = 0;
  const chats = new Set(), clients = new Set();
  const provenance = stream => (model, input, options) => {
    const output = new AssistantMessageEventStream(), source = stream(model, input, options);
    void (async () => { for await (const event of source) { const next = structuredClone(event);
      for (const message of [next.partial, next.message, next.error]) if (message?.usage?.cost) message.usage.cost.totalFromProvider = false;
      output.push(next);
    } output.end(); })(); return output;
  };
  const provider = { ...faux.provider, stream: provenance(faux.provider.stream), streamSimple: provenance(faux.provider.streamSimple) };
  async function connection() {
    const value = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
    clients.add(value); return value;
  }
  async function connect() {
    app = await openNativeApplication({ paths, scriptedProviders: [provider], ...options });
    client = await connection();
  }
  async function disconnect() {
    for (const chat of chats) await chat.dispose(); chats.clear();
    for (const connection of clients) await connection.dispose(); clients.clear(); client = undefined;
    await app?.close(); app = undefined;
  }
  async function http(path, body, method = body === undefined ? "GET" : "POST", headers = {}, success = true) {
    const response = await fetch(`${app.connection.httpOrigin}${path}`, { method, signal: AbortSignal.timeout(30000),
      headers: { Authorization: `Bearer ${app.connection.token}`, "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = response.status === 204 ? null : await response.json();
    if (success && !response.ok) {
      // Scratch-only diagnosis, never raw task input, prompt, result, headers or
      // private source. Preserve actual scheduler metadata before fixture cleanup.
      const snapshot = await app.runtime.engine.inspect(bg);
      console.error(JSON.stringify({ nativeHttpFailure: path, scheduling: snapshot.scheduling,
        submissions: snapshot.submissions.length, permissions: app.runtime.activePermissionAttempts,
        tasks: snapshot.tasks.map(({ record, state }) => ({ id: record.id, kind: record.kind, version: record.version,
          owner: record.owner, background: record.background, runtimeState: state.kind, status: record.state.status,
          until: record.state.until, phase: record.state.checkpoint?.phase, at: record.state.checkpoint?.at,
          checks: record.state.checkpoint?.checks, errors: record.state.checkpoint?.errors,
          inputKeys: record.input && typeof record.input === "object" ? Object.keys(record.input) : [],
          abortRequested: record.abortRequested, modelOperationUsed: record.modelOperation?.used })) }, null, 2));
    }
    if (success) assert.ok(response.ok, `${method} ${path}: ${JSON.stringify(value)}`);
    return { status: response.status, value };
  }
  const state = async section => (await fetchCoreStateSection(app.connection, section)).state;
  async function idle(chat) { await (await app.runtime.conversation(chat.id)).waitForIdle(bg); }
  const entries = async chat => (await (await app.runtime.conversation(chat.id)).entries({}, 1000, undefined, bg)).items;
  async function create(name = "Platform caller") {
    const chat = await ChatSession.create(await connection(), { name, model: { provider: faux.provider.id, id: faux.getModel().id } }); chats.add(chat); return chat;
  }
  async function open(id) { const chat = await ChatSession.open(await connection(), id); chats.add(chat); return chat; }
  async function begin(chat, name, args) {
    const id = `platform-${++serial}`;
    faux.setResponses([
      // Exercise real native discovery; the model must not force-call an unseen
      // deferred capability such as cancel, automations or host notifications.
      fauxAssistantMessage([fauxToolCall("tool_search", { query: name, limit: 1 }, { id: `${id}-search` })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" }),
      ...Array.from({ length: 20 }, () => fauxAssistantMessage("Operation finished"))]);
    await chat.submit(`Exercise ${id}`); return id;
  }
  async function card(chat) {
    const activity = await eventually(() => state("activity"), value => value.interactions.some(i => i.kind === "confirm" && i.sessionId === chat.id), "confirmation");
    return activity.interactions.find(i => i.kind === "confirm" && i.sessionId === chat.id);
  }
  async function answer(interaction, confirmed, success = true) {
    return http(`/app/interactions/${interaction.id}/respond`, { kind: "confirm", interactionId: interaction.id, confirmed }, "POST", {}, success);
  }
  async function finish(chat, name, isError = false) {
    await idle(chat);
    const trajectory = (await http(`/app/sessions/${chat.id}/trajectory`)).value;
    const tool = trajectory.items.findLast(i => i.role === "tool" && i.toolName === name);
    assert.ok(tool, `Actual native result for ${name}`); assert.equal(tool.isError, isError, JSON.stringify(tool)); return tool;
  }
  async function call(chat, name, args, confirmation, isError = false) {
    await begin(chat, name, args); if (confirmation !== undefined) await answer(await card(chat), confirmation);
    return finish(chat, name, isError);
  }
  try {
    await connect(); await updateModelProvider(app.connection, faux.provider.id, { enabled: true });
    await selectModelProvider(app.connection, faux.provider.id, faux.getModel().id);
  } catch (error) { await disconnect(); await rm(root, { recursive: true, force: true }); throw error; }
  return { root, paths, faux, create, open, http, state, idle, entries, begin, card, answer, finish, call,
    app: () => app, client: () => client,
    async reopen() { await disconnect(); faux.setResponses(Array.from({ length: 50 }, () => fauxAssistantMessage("Recovered wake handled"))); await connect(); },
    async close() { try { await disconnect(); } finally { if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome; await rm(root, { recursive: true, force: true }); } },
  };
}
