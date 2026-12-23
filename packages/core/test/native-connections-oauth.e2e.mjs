import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-mcp-sign-in-")));
process.env.HOME = root;
process.env.PI_MCP_ADAPTER_OAUTH_FILE_KEY = randomBytes(32).toString("base64");
const { acceptance, wait } = await import("./native-mcp-acceptance-support.mjs");
const file = join(root, "port"), calls = join(root, "calls");
const fixture = fileURLToPath(new URL("./fixtures/reference-mcp-server.mjs", import.meta.url));
const service = spawn(process.execPath, [fixture], { env: { PATH: process.env.PATH, HOME: root,
  REFERENCE_MCP_HTTP_PORT_FILE: file, REFERENCE_MCP_CALLS: calls, REFERENCE_MCP_OAUTH: "1" }, stdio: "inherit" });
const exited = once(service, "exit");
let f, holdHandshake = false, heldHandshake;
const slow = createServer((_request, response) => {
  if (holdHandshake) heldHandshake = response;
  else response.writeHead(503).end();
});
slow.listen(0, "127.0.0.1");
await once(slow, "listening");
try {
  const port = await wait(() => readFile(file, "utf8").catch(() => ""), Boolean, "HTTP reference server");
  const definition = { url: `http://127.0.0.1:${port}/mcp`, auth: "oauth",
    oauth: { clientId: "promi-fixture", redirectUri: "http://127.0.0.1:{port}/callback" } };
  f = await acceptance(root);
  const configure = servers => writeFile(f.paths.mcpFile, JSON.stringify({ mcpServers: servers,
    settings: { oauthCredentialStore: "encrypted-file" } }), { mode: 0o600 });
  // Reload never prompts; servers connect once turned on in Settings (all but "denied" here).
  const reload = async () => {
    await f.during(() => f.ok("/app/reload", "POST"));
    for (const row of (await f.state("settings")).connections)
      if (row.name !== "denied" && row.name !== "workspace-only" && row.status === "disabled") await f.ok(`/app/connections/${row.name}/enabled`, "POST", { enabled: true });
  };
  const path = name => `/app/connections/${name}/oauth`;
  const begin = async name => {
    const attempt = await f.ok(path(name), "POST", { action: "start" });
    assert.equal(attempt.status, "pending");
    const response = await fetch(attempt.authorizationUrl, { redirect: "manual" });
    assert.equal(response.status, 302);
    return { ...attempt, redirectUrl: response.headers.get("location") };
  };
  // Match the chat setup path: start empty, stage a workspace definition, then
  // submit the actual slash command via the regular chat connection.
  const chat = await f.view();
  assert.deepEqual((await f.state("settings")).connections, []);
  await mkdir(f.paths.workspaceDir, { recursive: true });
  await writeFile(join(f.paths.workspaceDir, ".mcp.json"), JSON.stringify({ mcpServers: { "workspace-only": definition } }), { mode: 0o600 });
  const reloadStarted = performance.now();
  await f.during(() => chat.submit("/reload"));
  console.log(`Fresh-profile workspace /reload: ${Math.round(performance.now() - reloadStarted)}ms`);
  const workspaceRow = await wait(async () => (await f.state("settings")).connections.find(row => row.name === "workspace-only"), Boolean, "workspace row after slash Reload");
  assert.equal(workspaceRow?.status, "disabled");
  assert.equal(workspaceRow?.switchable, true);
  await configure({ manual: definition, local: definition, denied: definition });
  await reload();
  assert.equal((await f.raw(path("denied"), "POST", { action: "start" })).status, 409);
  const status = async name => (await f.state("settings")).connections.find(row => row.name === name);
  assert.equal((await status("manual")).signIn, "available");
  const old = await begin("manual");
  await f.ok(path("manual"), "POST", { action: "cancel", id: old.id });
  const attempt = await begin("manual");
  assert.deepEqual(await f.ok(path("manual"), "POST", { action: "start" }),
    { status: "pending", id: attempt.id, authorizationUrl: attempt.authorizationUrl });
  const submit = (id, redirectUrl) => f.raw(path("manual"), "POST", { action: "submit", id, redirectUrl });
  assert.equal((await submit(old.id, old.redirectUrl)).status, 409);
  const wrongPath = new URL(attempt.redirectUrl); wrongPath.pathname = "/different";
  for (const invalid of [wrongPath.href, old.redirectUrl, new URL(attempt.redirectUrl).searchParams.get("code")]) {
    assert.equal((await submit(attempt.id, invalid)).status, 409);
  }
  for (const section of ["activity", "settings"]) {
    const state = JSON.stringify(await f.state(section));
    assert.ok(!state.includes(attempt.authorizationUrl) && !state.includes(new URL(attempt.redirectUrl).searchParams.get("state")));
  }
  assert.equal((await submit(attempt.id, attempt.redirectUrl)).status, 200);
  assert.equal((await status("manual")).status, "connected");
  assert.equal((await status("local")).status, "needs-auth");
  assert.equal(await readFile(calls, "utf8").catch(e => { if (e.code === "ENOENT") return ""; throw e; }), "");

  const login = await status("manual");
  const other = await status("local");
  await f.ok("/app/connections/manual/reconnect", "POST", { revision: login.revision });
  await wait(() => status("manual"), row => row.status === "connected" && !row.pending && row.revision !== login.revision, "reconnect with existing login");
  assert.equal((await status("local")).revision, other.revision);
  assert.equal((await f.raw("/app/connections/manual/reconnect", "POST", { revision: login.revision })).status, 409);
  const tool = `mcp__s${createHash("sha256").update("manual").digest("hex").slice(0, 15)}__echo`;
  const result = await f.turn(chat, "codemode", { code: `console.log(await tools.${tool}({text:"SIGNED_IN"}));` });
  assert.match(f.toolText(result), /REFERENCE_ECHO:SIGNED_IN/);

  const stale = await begin("local");
  await configure({ local: definition });
  await wait(() => status("local"), row => row.status === "not-connected", "edited configuration retires sign-in");
  assert.equal((await f.raw(path("local"), "POST", { action: "submit", id: stale.id, redirectUrl: stale.redirectUrl })).status, 409);
  await reload();
  const workspaceName = "workspace-only";
  await f.ok(`/app/connections/${workspaceName}/enabled`, "POST", { enabled: true });
  assert.equal((await status(workspaceName))?.status, "needs-auth");
  const cardChat = await f.view();
  assert.ok(f.app().runtime.pluginBindings().registry.snapshot().extension("promi.connections")?.tools?.some(tool => tool.name === "connections_sign_in"), "core registered connection sign-in");
  let cardId;
  await f.turn(cardChat, "codemode", { code: `console.log(await tools.connections_sign_in({server:${JSON.stringify(workspaceName)}}));` }, { handle: async card => {
    assert.equal(card.kind, "action_card");
    assert.equal(card.sessionId, cardChat.id);
    assert.equal(card.signIn?.server, workspaceName);
    assert.equal(card.state, "ready");
    cardId = card.id;
  } });
  assert.ok(cardId, "host offered a sign-in card");
  assert.equal((await status(workspaceName))?.signIn, "available");
  const cardStart = await f.ok(path(workspaceName), "POST", { cardId, request: { action: "start" } });
  assert.equal(cardStart.status, "pending");
  const consent = await fetch(cardStart.authorizationUrl, { redirect: "manual" });
  assert.equal(consent.status, 302);
  assert.equal((await fetch(consent.headers.get("location"))).status, 200);
  await wait(() => status(workspaceName), row => row.status === "connected", "card callback reconnects workspace service");
  // A saved, approved service with a stalled handshake must not hold the
  // composer open or delay publishing new off rows in Settings.
  await configure({ slow: { url: `http://127.0.0.1:${slow.address().port}/mcp`, auth: false, oauth: false } });
  await f.ok("/app/reload", "POST");
  await f.ok("/app/connections/slow/enabled", "POST", { enabled: true });
  holdHandshake = true;
  await writeFile(join(f.paths.workspaceDir, ".mcp.json"), JSON.stringify({ mcpServers: { "new-workspace-server": definition } }), { mode: 0o600 });
  const submitted = chat.submit("/reload");
  await wait(() => heldHandshake, Boolean, "approved slow connection began reconnecting");
  assert.equal(await Promise.race([submitted.then(() => "accepted"), new Promise(resolve => setTimeout(() => resolve("blocked"), 1000).unref())]), "accepted");
  assert.equal((await status("new-workspace-server"))?.status, "disabled");
  holdHandshake = false;
  heldHandshake.writeHead(503).end();
  await wait(() => status("slow"), row => row?.status === "failed", "failed handshake reported");
  // A newer disable must retire an in-flight attempt even when the service never replies.
  heldHandshake = undefined;
  holdHandshake = true;
  await f.ok("/app/connections/slow/reconnect", "POST", { revision: (await status("slow")).revision });
  await wait(() => heldHandshake, Boolean, "retry reached the stalled service");
  const pending = await status("slow");
  assert.equal(pending.pending, "connecting");
  await f.ok("/app/connections/slow/enabled", "POST", { enabled: false, revision: pending.revision, background: true });
  await wait(() => status("slow"), row => row.status === "disabled" && !row.pending, "disable cancels in-flight connection");
  holdHandshake = false;
  heldHandshake.end();
  console.log("Connected services OAuth and fresh-profile Reload passed.");
} finally {
  holdHandshake = false;
  heldHandshake?.end();
  slow.closeAllConnections();
  slow.close();
  service.kill();
  await exited;
  await f?.close();
  await rm(root, { recursive: true, force: true });
}
