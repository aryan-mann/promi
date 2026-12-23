// UNRUN. BUILT NORMAL application. Only upstream PROVIDER HTTP is deterministic.
// No scriptedModels, fake AgentSession, registry-only host, injected tool API, real
// account, secret or provider network. The actual canonical native provider factories,
// Models, root/codemode/nested ToolTasks, consent, source loader and private owner run.
// This exercises legacy scratch auth THROUGH the private owner; it does NOT prove a
// new Vault-selected route for DeepSeek/Google/Ollama/Antigravity (none is defined).
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinProviders } from "@promi/runtime/models";
import { context } from "@promi/runtime/native";
import { createAppPaths, openNativeApplication } from "../dist/native-bootstrap.mjs";
import { ChatClient, ChatSession, createWebSocketTransportFactory, fetchCoreStateSection,
  updateModelProvider, selectModelProvider, updatePlugin, reloadApp, respondToInteraction,
  updateSecurityPolicies, fetchSessionTrajectory } from "../dist/client.mjs";
for (const name of Object.keys(process.env)) if (/TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL|AWS_|GOOGLE_|AZURE_/iu.test(name)) throw new Error("Credential-free test environment required");
const directory = await realpath(await mkdtemp(join(tmpdir(), "promi-web-normal-")));
const previousHome = process.env.HOME, originalFetch = globalThis.fetch;
process.env.HOME = directory; process.env.PI_OFFLINE = "1";
process.env.OPENAI_API_KEY = "SCRATCH_OPENAI_NOT_AN_ACCOUNT"; process.env.DEEPSEEK_API_KEY = "SCRATCH_DEEPSEEK_NOT_AN_ACCOUNT"; process.env.GEMINI_API_KEY = "SCRATCH_GOOGLE_NOT_AN_ACCOUNT";
const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(directory, "profile"), PROMI_SHARED_AGENTS_DIR: join(directory, "shared"), PROMI_RUNTIME_REGISTRY_DIR: join(directory, "registry") } });
const openai = builtinProviders().find(p => p.id === "openai")?.getModels().find(m => m.api === "openai-responses" && m.id === "gpt-4.1-mini"), deepseek = builtinProviders().find(p => p.id === "deepseek")?.getModels().find(m => m.api === "openai-completions");
assert.ok(openai); assert.ok(deepseek);
const google = builtinProviders().find(p => p.id === "google")?.getModels().find(m => m.api === "google-generative-ai" && !m.id.includes("image")); assert.ok(google);
let app, client, chat, nextCode, hold, sequence = 0;
const requests = [];
const sse = events => new Response(events.map(data => `data: ${JSON.stringify(data)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
function response(code) {
  const id = `native-http-${++sequence}`, usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
  if (code) { const item = { type: "function_call", id, call_id: id, name: "codemode", arguments: JSON.stringify({ code }) };
    return sse([{ type: "response.created", response: { id, model: openai.id, status: "in_progress", output: [] } }, { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } }, { type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: item.arguments }, { type: "response.function_call_arguments.done", item_id: id, arguments: item.arguments }, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response: { id, model: openai.id, status: "completed", output: [item], usage } }]);
  }
  const item = { type: "message", id, role: "assistant", status: "completed", content: [{ type: "output_text", text: "NATIVE_HTTP_FINISHED", annotations: [] }] };
  return sse([{ type: "response.output_item.added", item: { ...item, content: [] } }, { type: "response.content_part.added", item_id: id, content_index: 0, part: { type: "output_text", text: "", annotations: [] } }, { type: "response.output_text.delta", item_id: id, content_index: 0, delta: "NATIVE_HTTP_FINISHED" }, { type: "response.output_text.done", item_id: id, content_index: 0, text: "NATIVE_HTTP_FINISHED" }, { type: "response.output_item.done", item }, { type: "response.completed", response: { id, status: "completed", model: openai.id, output: [item], usage } }]);
}
function searchResponse(marker = "DEEPSEEK_GROUNDED_RESULT") {
  return sse([{ type: "message_start", message: { id: "deepseek", role: "assistant", model: deepseek.id, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "search", name: "web_search", input: { query: "native" } } },
    { type: "content_block_start", index: 1, content_block: { type: "web_search_tool_result", tool_use_id: "search", content: [{ type: "web_search_result", title: "Provider source", url: "https://example.test/native" }] } },
    { type: "content_block_start", index: 2, content_block: { type: "text", text: marker } }, { type: "content_block_stop", index: 2 }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }, { type: "message_stop" }]);
}
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init), url = new URL(request.url);
  if (url.hostname === "api.openai.com") { const body = JSON.parse(await request.text()); assert.equal(url.pathname, "/v1/responses");
    // Main Chat greeting and post-tool generation use the SAME real SDK adapter.
    const code = nextCode; nextCode = undefined; return response(code);
  }
  if (url.hostname === "api.deepseek.com") { const body = JSON.parse(await request.text()); requests.push({ url: request.url, body });
    assert.equal(url.pathname, "/anthropic/v1/messages"); assert.equal(body.tools[0].type, "web_search_20260209");
    if (hold) { const pending = hold; hold = undefined; pending.entered = true;
      return new Promise((resolve, reject) => { pending.release = () => resolve(searchResponse("MUST_NOT_PUBLISH_OLD_OWNER")); request.signal.addEventListener("abort", () => { pending.aborted = true; reject(new Error("fixture aborted")); }, { once: true }); });
    }
    return searchResponse();
  }
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return originalFetch(input, init);
  throw new Error(`Unexpected provider network destination: ${url.origin}`);
};
async function until(read, predicate, label) { const deadline = Date.now() + 30000; for (;;) { const value = await read(); if (predicate(value)) return value; if (Date.now() > deadline) throw new Error(`Timed out: ${label}`); await new Promise(resolve => setTimeout(resolve, 20)); } }
const state = async section => (await fetchCoreStateSection(app.connection, section)).state;
async function turn(code) { nextCode = code; await chat.submit("Run the explicit native web workflow"); await (await app.runtime.conversation(chat.id)).waitForIdle(context.BACKGROUND_CONTEXT); }
const file = join(paths.agentDir, "web-search.json");
try {
  app = await openNativeApplication({ paths }); // normal entry, no provider/Models/tool injection
  // Claim the genuinely empty scratch profile before creating optional plugin settings.
  // An unmarked nonempty profile must continue to be rejected by the real migration fence.
  await mkdir(paths.agentDir, { recursive: true }); await writeFile(file, JSON.stringify({ provider: "deepseek", model: deepseek.id }));
  await updateModelProvider(app.connection, "openai", { enabled: true }); await updateModelProvider(app.connection, "deepseek", { enabled: true });
  await updateModelProvider(app.connection, "google", { enabled: true });
  await selectModelProvider(app.connection, "openai", openai.id);
  client = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
  chat = await ChatSession.create(client, { name: "Native web private-owner workflow", model: { provider: "openai", id: openai.id } });
  const settings = await state("settings"), policies = settings.security.policies;
  await updateSecurityPolicies(app.connection, { revision: policies.revision, activePolicyIds: [...policies.activePolicyIds, "web-fixture"], judge: policies.judge, seeded: policies.seeded, policies: [...policies.policies, { id: "web-fixture", name: "Explicit scratch web calls", rules: [{ id: "allow", tools: ["codemode", "web_search", "url_context"], effect: "allow", when: true }] }] });
  assert.equal((await state("settings")).plugins.find(p => p.id === "pi-web-search")?.enabled, false);

  // Turning it on in Settings is the approval: no code prompt.
  await updatePlugin(app.connection, "pi-web-search", { preference: "enabled" }); await reloadApp(app.connection);
  const webPlugin = (await state("settings")).plugins.find(p => p.id === "pi-web-search");
  assert.equal(webPlugin.enabled, true, JSON.stringify(webPlugin));
  const hasUrl = async id => (await (await app.runtime.conversation(id)).agent(context.BACKGROUND_CONTEXT)).callable.some(t => t.name === "url_context");
  // Profile default remains OpenAI. This separate chat explicitly selects Google.
  const otherClient = await ChatClient.connect({ serverId: app.connection.serverId, transport: createWebSocketTransportFactory(app.connection) });
  const other = await ChatSession.create(otherClient, { name: "Google URL selection", model: { provider: google.provider, id: google.id } });
  try {
    assert.equal(await hasUrl(chat.id), false); assert.equal(await hasUrl(other.id), true);
    await other.setModel({ provider: openai.provider, id: openai.id });
    assert.equal(await hasUrl(other.id), false);
    await other.setModel({ provider: google.provider, id: google.id });
    assert.equal(await hasUrl(other.id), true);
    await reloadApp(app.connection);
    assert.equal(await hasUrl(chat.id), false); assert.equal(await hasUrl(other.id), true);
    // Existing grounded transcript below supplies a fork entry without another turn.
  } finally { await other.dispose(); await otherClient.dispose(); }
  await turn('console.log(await tools.web_search({query:"native"}));');
  const actual = await fetchSessionTrajectory(app.connection, chat.id), publicResult = JSON.stringify(actual);
  assert.ok(!publicResult.includes("SCRATCH_"), "Private fixture credential must not reach transcript");
  assert.ok(publicResult.includes("DEEPSEEK_GROUNDED_RESULT") && publicResult.includes("https://example.test/native"), JSON.stringify({ requests: requests.length, tools: actual.items.filter(i => i.role === "tool") }));
  const source = await app.runtime.conversation(chat.id);
  await chat.setModel({ provider: google.provider, id: google.id });
  const fork = await app.service.forkChat(chat.id, "");
  assert.equal(await hasUrl(fork.id), true);
  await chat.setModel({ provider: openai.provider, id: openai.id });
  assert.equal(await hasUrl(chat.id), false); assert.equal(await hasUrl(fork.id), true);
  assert.ok(source.id);
  const before = requests.length; await writeFile(file, "{invalid");
  await turn('console.log(await tools.web_search({query:"must not fall back"}));');
  assert.equal(requests.length, before, "Invalid dedicated config MUST NOT fall back to OpenAI");
  const config = JSON.stringify({ provider: "deepseek", model: deepseek.id }); await writeFile(file, config);
  const pending = { entered: false, aborted: false }; hold = pending;
  nextCode = 'console.log(await tools.web_search({query:"source ABA"}));'; await chat.submit("Run source-ABA workflow");
  await until(() => Promise.resolve(pending.entered), Boolean, "actual provider request admitted");
  await writeFile(file, JSON.stringify({ provider: "openai", model: openai.id })); await writeFile(file, config);
  await until(() => Promise.resolve(pending.aborted), Boolean, "original private owner revoked after A-B-A"); pending.release();
  await (await app.runtime.conversation(chat.id)).waitForIdle(context.BACKGROUND_CONTEXT);
  assert.ok(!JSON.stringify(chat.state.transcript).includes("MUST_NOT_PUBLISH_OLD_OWNER"));
  assert.ok(!JSON.stringify(chat.state.transcript).includes("SCRATCH_"));
  await updatePlugin(app.connection, "pi-web-search", { preference: "disabled" }); await reloadApp(app.connection);
  assert.equal((await state("settings")).plugins.find(p => p.id === "pi-web-search").enabled, false);
} finally {
  globalThis.fetch = originalFetch; await chat?.dispose(); await client?.dispose(); await app?.close();
  delete process.env.OPENAI_API_KEY; delete process.env.DEEPSEEK_API_KEY; delete process.env.GEMINI_API_KEY;
  if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
  await rm(directory, { recursive: true, force: true });
}
process.stderr.write("Normal native web consent/per-chat-selection/fork/private-owner/config/fallback/ABA workflow completed\n");
