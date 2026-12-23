// Exercise the compiled core, its real plugin approval flow, and the published adapter.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { typesafeProvider } from "@promi/runtime/models";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-upstream-mcp-")));
process.env.HOME = root;
const { acceptance, wait } = await import("./native-mcp-acceptance-support.mjs");
const calls = join(root, "calls.jsonl");
const fixture = fileURLToPath(new URL("./fixtures/reference-mcp-server.mjs", import.meta.url));
const portFile = join(root, "port");
const http = spawn(process.execPath, [fixture], {
  env: { PATH: process.env.PATH, HOME: root, REFERENCE_MCP_CALLS: calls, REFERENCE_MCP_HTTP_PORT_FILE: portFile }, stdio: "ignore",
});
const exited = once(http, "exit");
const echo = server => `mcp__s${createHash("sha256").update(server).digest("hex").slice(0, 15)}__echo`;
let f;
try {
  const port = await wait(() => readFile(portFile, "utf8").catch(() => ""), Boolean, "reference HTTP port");
  const baseline = typesafeProvider().getAllModels().find(model => model.type === "classifier");
  assert.ok(baseline);
  let judgeCalls = 0;
  f = await acceptance(root, { decorateProvider: provider => ({
    ...provider, getAllModels: () => [...provider.getModels(), { ...baseline, id: "fixture", provider: provider.id }],
    classify: async (model, request) => {
      judgeCalls++;
      return { api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
        answers: Object.fromEntries(Object.keys(request.questions).map(key => [key, { type: "choice", choice: "allow", confidence: 1, probabilities: { allow: 1 } }])) };
    },
  }) });
  // Connections are core: no plugin row can turn them off.
  assert.equal((await f.state("settings")).plugins.some(p => p.id === "pi-mcp-adapter"), false);
  const definition = { command: process.execPath, args: [fixture],
    env: { REFERENCE_MCP_CALLS: calls, REFERENCE_MCP_PIDS: join(root, "server-pids") }, approveTools: ["echo"] };
  const servers = () => writeFile(f.paths.mcpFile, JSON.stringify({ mcpServers: { reference: definition,
    http: { url: `http://127.0.0.1:${port}/mcp`, auth: false, oauth: false },
    vault: { url: `http://127.0.0.1:${port}/blocked`, hostCredential: {
      version: 1, mode: "host", binding: "mcp:saved-selector", header: "authorization", prefix: "Bearer ", replaceLegacy: true,
    } } } }), { mode: 0o600 });
  await servers();
  // Reload never prompts: servers stay off, and nothing starts, until turned on in Settings.
  await f.during(() => f.ok("/app/reload", "POST"));
  await assert.rejects(access(join(root, "server-pids")), { code: "ENOENT" });
  assert.deepEqual((await f.state("settings")).connections.map(row => [row.name, row.status, row.switchable ?? false]),
    [["http", "disabled", true], ["reference", "disabled", true], ["vault", "blocked", false]]);
  for (const name of ["reference", "http"]) await f.during(() => f.ok(`/app/connections/${name}/enabled`, "POST", { enabled: true }));
  const starts = () => readFile(join(root, "server-pids"), "utf8");
  const original = await starts();
  const service = async name => (await f.state("settings")).connections.find(row => row.name === name);
  const previous = await service("http");
  await f.ok("/app/connections/http/enabled", "POST", { enabled: false, revision: previous.revision });
  assert.equal((await f.raw("/app/connections/http/reconnect", "POST", { revision: previous.revision })).status, 409);
  await f.ok("/app/connections/http/enabled", "POST", { enabled: true, background: true, revision: (await service("http")).revision });
  await wait(() => service("http"), row => row.status === "connected" && !row.pending, "HTTP connected in background");
  assert.equal(await starts(), original, "switching HTTP keeps the stdio process");
  // Unchanged discovery retains healthy services.
  await f.during(() => f.ok("/app/reload", "POST"));
  assert.equal(await starts(), original, "ordinary reload preserves the healthy process");
  const status = (await f.state("settings")).connections;
  assert.deepEqual(status.map(row => [row.name, row.status]), [["http", "connected"], ["reference", "connected"], ["vault", "blocked"]]);
  let chat = await f.view();
  const invoke = confirmed => f.turn(chat, "codemode", { code: `console.log(await tools.${echo("reference")}({text: "UPSTREAM"}));` }, { error: !confirmed, handle: async interaction => {
    assert.equal(interaction.title, "Allow reference / echo?");
    await f.respond(interaction, { kind: "confirm", confirmed });
  } });
  await invoke(false);
  const result = await invoke(true);
  assert.match(f.toolText(result), /REFERENCE_ECHO:UPSTREAM/);
  const remote = await f.turn(chat, "codemode", { code: `console.log(await tools.${echo("http")}({text: "UPSTREAM_HTTP"}));` });
  assert.match(f.toolText(remote), /REFERENCE_ECHO:UPSTREAM_HTTP/);
  await f.turn(chat, "codemode", { code: `await tools[${JSON.stringify(echo("reference").replace(/__echo$/, "__app-only"))}]({});` }, { error: true });
  const appName = echo("reference").replace(/__echo$/, "__app");
  const open = accepted => f.turn(chat, "codemode", { code: `console.log(await tools.${appName}({text:"INPUT"}));` },
    { handle: async prompt => {
      assert.equal(prompt.title, "Open reference app?");
      assert.equal(prompt.sessionId, chat.id);
      await f.respond(prompt, { kind: "confirm", confirmed: accepted });
    } });
  const presentations = async () => (await f.state("activity")).canvasPresentations.filter(p => p.item.kind === "mcp_app");
  assert.match(f.toolText(await open(false)), /"label":"INPUT"/);
  assert.deepEqual(await presentations(), []);
  assert.match(f.toolText(await open(true)), /"label":"INPUT"/);
  const [presentation] = await presentations();
  assert.equal(presentation.sessionId, chat.id);
  assert.equal(presentation.item.config.toolName, "app");
  const viewPath = (chatId, appId) => `/app/sessions/${chatId}/mcp-apps/${appId}/view`;
  const stranger = await f.view();
  assert.equal((await f.raw(viewPath(stranger.id, presentation.id), "POST")).status, 404);
  const path = viewPath(chat.id, presentation.id);
  const view = await f.ok(path, "POST");
  assert.deepEqual(view.arguments, { text: "INPUT" });
  assert.deepEqual(view.result.structuredContent, { label: "INPUT" });
  assert.deepEqual(view.result.content, [{ type: "text", text: "REFERENCE_APP_OPENED" }]);
  const document = path => fetch(new URL(path, f.app().connection.httpOrigin));
  const html = await document(view.path);
  assert.equal(html.status, 200);
  assert.match(html.headers.get("content-security-policy"), /sandbox allow-scripts(?:;|$)/);
  assert.match(html.headers.get("content-security-policy"), /connect-src 'none'/);
  assert.equal(html.headers.get("cache-control"), "no-store");
  assert.match(await html.text(), /ui\/notifications\/tool-result/);
  assert.equal((await document(view.path)).status, 404);
  const request = path.replace(/view$/, "request");
  const call = (name, arguments_ = {}, scope = view) => ({ method: "tools/call", viewToken: scope.viewToken, name, arguments: arguments_ });
  const appOnly = echo("reference").replace(/__echo$/, "__app-only");
  assert.equal((await fetch(new URL(request, f.app().connection.httpOrigin), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(call("app-only")),
  })).status, 401);
  assert.equal((await f.raw(request.replace(chat.id, stranger.id), "POST", call("app-only"))).status, 404);
  assert.equal((await f.raw(request, "POST", call("model-only"))).status, 404);
  const unopened = await f.ok(path, "POST");
  assert.equal((await f.raw(request, "POST", call("app-only", {}, unopened))).status, 404);
  assert.equal((await f.raw(request, "POST", call("app-only", { large: " ".repeat(64 * 1024) }))).status, 413);
  assert.equal((await f.raw(request, "POST", call("other-server"))).status, 404);
  assert.deepEqual(await f.ok(request, "POST", call("app-only")), {
    content: [{ type: "text", text: "APP_ONLY_CALLED" }],
  });
  assert.equal(view.serverResources, true);
  const read = uri => ({ method: "resources/read", uri, viewToken: view.viewToken });
  assert.equal((await f.raw(request, "POST", read("https://example.invalid/unlisted"))).status, 404);
  assert.match((await f.ok(request, "POST", read("ref://notes"))).contents[0].text, /REFERENCE_NOTES_CONTENT/);
  await f.policies([
    { id: "deny-app-only", tools: [appOnly], effect: "deny", when: true },
    { id: "judge-echo", tools: [echo("reference")], judge: { text: "Allow forwarding this test text" } },
    { id: "ask-slow", tools: [echo("reference").replace(/__echo$/, "__slow")], effect: "ask", when: true },
  ]);
  assert.equal((await f.raw(request, "POST", call("app-only"))).status, 400);
  const policy = (await f.ok("/app/security/policies")).policies;
  await f.ok("/app/security/policies", "PUT", { ...policy, judge: { ...policy.judge, model: `${f.model.provider}/fixture` } });
  const appEcho = await f.during(() => f.ok(request, "POST", call("echo", { text: "APP_ECHO" })), async prompt => {
    assert.equal(prompt.title, "Allow reference / echo?");
    assert.equal(prompt.sessionId, chat.id);
    await f.respond(prompt, { kind: "confirm", confirmed: true });
  });
  assert.equal(appEcho.content[0].text, "REFERENCE_ECHO:APP_ECHO");
  assert.equal(judgeCalls, 1);
  const journal = async () => (await readFile(calls, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  // Wait for the real native confirmation and the server effect, then close only this view.
  const slow = f.raw(request, "POST", call("slow"));
  void slow.catch(() => {});
  await f.during(async () => {
    await wait(journal, rows => rows.some(row => row.text === "SLOW_STARTED"), "app call starts");
  }, async prompt => {
    assert.match(prompt.message, /__slow/);
    assert.equal(prompt.sessionId, chat.id);
    await f.respond(prompt, { kind: "confirm", confirmed: true });
  });
  assert.deepEqual(await f.ok(path + "/close", "POST", { viewToken: view.viewToken }), { closed: true });
  assert.notEqual((await slow).status, 200);
  await wait(journal, rows => rows.some(row => row.text === "SLOW_CANCELLED"), "server sees view cancellation");
  assert.equal((await f.raw(request, "POST", call("echo", { text: "CLOSED" }))).status, 404);
  assert.equal((await document(unopened.path)).status, 200);
  let throttled = false;
  for (let i = 0; i < 31; i++) {
    const status = (await f.raw(request, "POST", call("other-server", {}, unopened))).status;
    if (status === 429) { throttled = true; break; }
    assert.equal(status, 404);
  }
  assert.ok(throttled, "Requests from a second view share the app's rate limit");
  assert.deepEqual(await f.ok(path.replace(/view$/, "close").replace(chat.id, stranger.id), "POST"), { closed: false });
  const pending = await f.ok(path, "POST");
  assert.deepEqual(await f.ok(path.replace(/view$/, "close"), "POST"), { closed: true });
  assert.equal((await document(pending.path)).status, 404);
  await open(true);
  const live = (await presentations()).find(p => !p.closed);
  const livePath = viewPath(chat.id, live.id);
  const retired = await f.ok(livePath, "POST");
  assert.equal((await document(retired.path)).status, 200);
  await chat.dispose();
  await wait(async () => (await f.raw(livePath.replace(/view$/, "request"), "POST", call("model-only", {}, retired))).value,
    value => value?.error === "This app view has ended.", "disposed chat revokes its view");
  chat = await f.view(chat.id);
  const revoked = await f.ok(livePath, "POST");
  await writeFile(f.paths.mcpFile, JSON.stringify({ mcpServers: {} }));
  await wait(() => f.state("settings"), settings => settings.connections.every(row => row.status !== "connected"), "retire changed sources");
  assert.equal((await document(revoked.path)).status, 404);
  assert.equal((await f.raw(viewPath(chat.id, live.id), "POST")).status, 404);
  assert.equal((await presentations()).find(p => p.id === live.id).closed.reason, "source-revoked");
  await f.turn(chat, "codemode", { code: `console.log(await tools.${echo("reference")}({text: "RETIRED"}));` }, { error: true });
  assert.deepEqual((await readFile(calls, "utf8")).trim().split("\n").map(line => JSON.parse(line)), [
    { tool: "echo", text: "UPSTREAM" }, { tool: "echo", text: "UPSTREAM_HTTP" },
    { tool: "app", text: "INPUT" }, { tool: "app", text: "INPUT" },
    { tool: "app-only", text: "APP_ONLY_CALLED" }, { tool: "echo", text: "APP_ECHO" },
    { tool: "slow", text: "SLOW_STARTED" }, { tool: "slow", text: "SLOW_CANCELLED" },
    { tool: "app", text: "INPUT" },
  ]);
  // Turned-on servers reconnect at the next start without Reload, and /reload in a chat never waits on a prompt.
  await servers(); await f.reopen();
  await wait(async () => (await f.state("settings")).connections ?? [], rows => rows.some(row => row.name === "reference" && row.status === "connected"), "reconnect at startup");
  await f.ok("/app/connections/reference/enabled", "POST", { enabled: false });
  assert.equal((await f.state("settings")).connections.find(row => row.name === "reference")?.status, "disabled");
  const after = await f.view();
  await f.during(() => after.submit("/reload"));
  assert.equal((await f.state("settings")).connections.find(row => row.name === "reference")?.status, "disabled");
  console.log("Upstream MCP tools, app call scope, policies, judge, approvals and view cancellation passed.");
} finally {
  http.kill();
  await exited;
  await f?.close();
  await rm(root, { recursive: true, force: true });
}
