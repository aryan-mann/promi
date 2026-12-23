// Actual built application/browser-client boundary; provider only is synthetic. No live inference.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage, AssistantMessageEventStream } from "@promi/runtime/models";
import { context } from "@promi/runtime/native";
import { createAppPaths, openPluginlessNativeApplication } from "../dist/native-bootstrap.mjs";
import { ChatClient, ChatSession, createWebSocketTransportFactory, updateModelProvider, selectModelProvider,
  fetchCoreStateSection, getComposerAutocomplete, listCommands, listCommandCompletions } from "../dist/client.mjs";

for (const name of Object.keys(process.env)) if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Credential-free environment required");
const root = await realpath(await mkdtemp(join(tmpdir(), "promi-native-browser-open-")));
process.env.HOME = root;
process.env.PI_OFFLINE = "1";
const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_SHARED_AGENTS_DIR: join(root, "shared"), PROMI_RUNTIME_REGISTRY_DIR: join(root, "registry") } });
const faux = fauxProvider({ tokensPerSecond: Infinity });
let provenance = false;
// The sole provider fixture forwards genuine native events, adding the declared native
// billing field after faux's estimator (which otherwise drops it from scripted messages).
const withProvenance = stream => (model, transcript, options) => {
  const flag = provenance, source = stream(model, transcript, options), output = new AssistantMessageEventStream();
  void (async () => {
    for await (const event of source) {
      const next = structuredClone(event);
      for (const message of [next.partial, next.message, next.error]) if (message?.usage?.cost) message.usage.cost.totalFromProvider = flag;
      output.push(next);
    }
    output.end();
  })();
  return output;
};
const provider = { ...faux.provider, stream: withProvenance(faux.provider.stream), streamSimple: withProvenance(faux.provider.streamSimple) };
let app, client, chat;
try {
  // Metadata-only startup uses the actual built-in factories, no fake auth or sign-in.
  app = await openPluginlessNativeApplication({ paths });
  const openai = (await fetchCoreStateSection(app.connection, "models")).state.modelProviders.find(row => row.id === "openai");
  assert.equal(openai?.supportsOAuth, true, "native OpenAI-owned ChatGPT sign-in must be offered");
  assert.equal(openai?.oauth, undefined, "discovery must not initiate sign-in");
  await app.close(); app = undefined;
  app = await openPluginlessNativeApplication({ paths, scriptedProviders: [provider] });
  client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
  chat = await ChatSession.create(client, { name: "Browser-style opening before model setup" });
  const id = chat.id;
  await chat.dispose(); chat = undefined;
  await client.dispose(); client = undefined;
  client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
  // App.tsx always supplies this UUID from its opening profiler, unlike the old smoke probe.
  chat = await ChatSession.open(client, id, randomUUID());
  assert.equal(chat.id, id);
  assert.equal(chat.state.snapshot.phase, "idle");
  assert.deepEqual(chat.state.transcript, []);
  assert.equal((await client.listSessions()).some(row => row.id === id), true);
  const diagnostics = (await fetchCoreStateSection(app.connection, "bootstrap")).state.diagnostics;
  for (let i = 0; i < 4; i++) assert.deepEqual(await getComposerAutocomplete(app.connection, id), { triggerCharacters: [], generation: 0 });
  assert.deepEqual((await listCommands(app.connection, id)).map(command => command.name), ["compact", "reload", "name", "fork", "display"]);
  assert.deepEqual(await listCommandCompletions(app.connection, id, "name", ""), []);
  await assert.rejects(getComposerAutocomplete(app.connection, randomUUID()));
  assert.deepEqual((await fetchCoreStateSection(app.connection, "bootstrap")).state.diagnostics, diagnostics,
    "passive absent capabilities must not emit a toast on chat open, retry or reconnect");
  await updateModelProvider(app.connection, faux.provider.id, { enabled: true });
  await selectModelProvider(app.connection, faux.provider.id, faux.getModel().id);
  await chat.setModel({ provider: faux.provider.id, id: faux.getModel().id });
  // Native 1.5 real providers attach cost provenance; the old synthetic defaults omitted it.
  for (const totalFromProvider of [false, true]) {
    provenance = totalFromProvider;
    faux.setResponses([fauxAssistantMessage("Usage provenance preserved")]);
    await chat.submit("Exercise native usage shape");
    const deadline = Date.now() + 15000;
    while (true) {
      const graph = await app.runtime.engine.inspect(context.BACKGROUND_CONTEXT);
      if (faux.getPendingResponseCount() === 0 && graph.tasks.length === 0) break;
      if (Date.now() > deadline) throw new Error("Native usage turn did not settle");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await client.dispose(); client = undefined; chat = undefined;
    client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
    chat = await ChatSession.open(client, id, randomUUID());
    const replies = chat.state.transcript.filter(item => item.role === "assistant");
    assert.equal(replies.at(-1)?.usage?.cost.totalFromProvider, totalFromProvider);
  }
} finally {
  await chat?.dispose(); await client?.dispose(); await app?.close();
  await rm(root, { recursive: true, force: true });
}
process.stderr.write("Actual browser-style traced native chat opening completed\n");
