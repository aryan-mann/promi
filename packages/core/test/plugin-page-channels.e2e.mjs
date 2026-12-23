import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acceptance, wait } from "./native-mcp-acceptance-support.mjs";
import { closePluginPage, createPluginPageChannelConnection, openPluginPage, readPluginPagePermission, revokePluginPageApproval } from "../dist/client.mjs";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-canvas-channel-")));
const pluginRoot = join(root, "plugins"), plugin = "canvas-channels-demo";
let f, socket, denied;
try {
  await mkdir(pluginRoot);
  await cp(fileURLToPath(new URL("../../../examples/canvas-channels-plugin", import.meta.url)), join(pluginRoot, plugin), { recursive: true });
  process.env.PROMI_PLUGIN_DIRS = pluginRoot;
  f = await acceptance(root);
  await f.during(() => f.ok(`/app/plugins/${plugin}`, "PATCH", { preference: "enabled" }));
  await wait(async () => (await f.state("settings")).plugins.find(p => p.id === plugin), row => row?.enabled, "plugin enabled");
  const { connection } = f.app();
  const chat = await f.view(), other = await f.view();
  const before = await f.trajectory(chat);
  const permission = await readPluginPagePermission(connection, plugin, "demo");
  await assert.rejects(openPluginPage(connection, chat.id, plugin, "demo", { fingerprint: permission.fingerprint }));
  const page = await openPluginPage(connection, chat.id, plugin, "demo", { fingerprint: permission.fingerprint, decision: "remember" });
  const document = await fetch(new URL(page.path, connection.httpOrigin));
  assert.equal(document.status, 200);
  assert.match(document.headers.get("content-security-policy") ?? "", /connect-src 'none'/u);
  const html = await document.text();
  assert.match(html, /promi:channels.open/u);
  assert.ok(page.channelNonce && html.includes(page.channelNonce));
  assert.ok(!html.includes(page.accessToken));
  assert.notEqual((await fetch(new URL(page.path, connection.httpOrigin))).status, 200);

  denied = createPluginPageChannelConnection({ ...connection, token: "invalid" });
  const refused = Promise.withResolvers(); denied.once("connect_error", refused.resolve); denied.once("connect", () => refused.reject(new Error("Bad bearer admitted")));
  denied.connect(); await refused.promise; denied.disconnect();
  socket = createPluginPageChannelConnection(connection);
  const connected = Promise.withResolvers(); socket.once("connect", connected.resolve); socket.once("connect_error", connected.reject);
  socket.connect(); await connected.promise;
  const open = (name, channelId, sessionId = chat.id, accessToken = page.accessToken, args = null) => socket.timeout(4000).emitWithAck("channel:open", { sessionId, accessToken, channelId, name, args });
  assert.equal((await open("anything-else", randomUUID())).ok, false);
  assert.equal((await open("echo", randomUUID(), other.id)).ok, false);

  // Output ACK comes from consumption, not socket delivery. Echo holds input credit until then.
  const echoId = randomUUID();
  assert.deepEqual(await open("echo", echoId), { ok: true, direction: "duplex" });
  const read = Promise.withResolvers();
  socket.once("channel:data", (frame, ack) => read.resolve({ frame, ack }));
  const payload = new Uint8Array([0, 27, 255, 42]);
  let accepted = false;
  const write = socket.timeout(4000).emitWithAck("channel:data", { channelId: echoId, bytes: payload }).then(result => { accepted = true; return result; });
  const echoed = await read.promise;
  assert.equal(echoed.frame.channelId, echoId);
  assert.deepEqual([...new Uint8Array(echoed.frame.bytes)], [...payload]);
  assert.equal(accepted, false);
  echoed.ack({ ok: true }); assert.deepEqual(await write, { ok: true });

  const singleId = randomUUID(), single = Promise.withResolvers();
  socket.once("channel:data", (frame, ack) => single.resolve({ frame, ack }));
  assert.equal((await open("echo", singleId, chat.id, page.accessToken, true)).ok, true);
  const singleWrite = socket.timeout(4000).emitWithAck("channel:data", { channelId: singleId, bytes: payload });
  const singleReply = await single.promise;
  assert.equal(singleReply.frame.channelId, singleId);
  singleReply.ack({ ok: true });
  assert.deepEqual(await singleWrite, { ok: true });

  const welcomeId = randomUUID(), welcome = Promise.withResolvers();
  socket.once("channel:data", (frame, ack) => welcome.resolve({ frame, ack }));
  assert.deepEqual(await open("welcome", welcomeId), { ok: true, direction: "receive" });
  const message = await welcome.promise;
  assert.equal(message.frame.channelId, welcomeId);
  assert.equal(new TextDecoder().decode(message.frame.bytes), "Connected to the plugin.");
  assert.equal((await socket.timeout(4000).emitWithAck("channel:data", { channelId: welcomeId, bytes: payload })).ok, false);
  message.ack({ ok: true });

  const revoke = Promise.withResolvers();
  const onClose = ({ channelId }) => { if (channelId === echoId) revoke.resolve(); };
  socket.on("channel:close", onClose);
  await revokePluginPageApproval(connection, permission.fingerprint);
  await revoke.promise;
  socket.off("channel:close", onClose);
  assert.equal((await open("echo", randomUUID())).ok, false);
  const once = await openPluginPage(connection, chat.id, plugin, "demo", { fingerprint: permission.fingerprint, decision: "once" });
  const closeId = randomUUID(), closed = Promise.withResolvers();
  socket.on("channel:close", ({ channelId }) => { if (channelId === closeId) closed.resolve(); });
  assert.equal((await open("echo", closeId, chat.id, once.accessToken)).ok, true);
  await closePluginPage(connection, chat.id, once.accessToken);
  await closed.promise;
  assert.deepEqual((await f.trajectory(chat)).items, before.items);
  console.log("Canvas channel acceptance: approved binary round trip, direction, credit, chat binding, and revocation");
} finally {
  socket?.disconnect(); denied?.disconnect(); await f?.close(); await rm(root, { recursive: true, force: true });
}
