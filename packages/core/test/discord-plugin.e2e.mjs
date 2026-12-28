// Real compiled plugin, Vault binding and tool invocations. Only Discord HTTP and inference are synthetic.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-discord-")));
process.env.HOME = root;
const bot = "123456789012345678", channel = "223456789012345678", guild = "323456789012345678";
const replyTo = "423456789012345678", id = "523456789012345678";
const secret = randomBytes(32).toString("hex"), password = randomBytes(24).toString("hex");
const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX7sAAAAASUVORK5CYII=", "base64");
const network = globalThis.fetch, posts = [];
let requests = 0, missingReceipt = false, f;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "127.0.0.1") return network(input, init);
  requests++;
  assert.equal(url.origin, "https://discord.com");
  assert.ok(init.headers.get("authorization") === `Bot ${secret}`, "Expected the synthetic bot binding");
  if (url.pathname === "/api/v10/users/@me") return Response.json({ id: bot, username: "Test", bot: true });
  const path = `/api/v10/channels/${channel}`;
  if (url.pathname === path) return Response.json({ id: channel, guild_id: guild, type: 0, name: "test" });
  assert.equal(url.pathname, `${path}/messages`);
  assert.equal(init.method, "POST");
  const req = new Request(url, init);
  const form = req.headers.get("content-type").startsWith("multipart/") ? await req.formData() : null;
  const payload = form ? JSON.parse(form.get("payload_json")) : await req.json();
  posts.push({ payload, form });
  const attachments = (payload.attachments ?? []).map(({ filename, id }) => ({ filename, size: form.get(`files[${id}]`).size }));
  return Response.json({ channel_id: channel, id, author: { id: bot }, message_reference: payload.message_reference,
    attachments: missingReceipt ? [] : attachments.reverse() });
};
try {
  const { acceptance, wait } = await import("./native-mcp-acceptance-support.mjs");
  f = await acceptance(root, { secrets: [secret, password] });
  const chat = await f.view(), dir = f.paths.artifactsDir;
  const plugin = async () => (await f.state("settings")).plugins.find(p => p.id === "discord");
  const guide = "promi://plugin/discord/index.md";
  assert.equal((await plugin()).enabled, false);
  assert.equal((await plugin()).documentation, guide);
  await f.turn(chat, "read_tools", { tools: [{ name: "settings" }] });
  const settings = async (parameters, handle) => JSON.parse(f.toolText(await f.turn(chat, "call_tools",
    { tool: { name: "settings" }, parameters }, { handle })));
  const match = (await settings({ kind: "search", query: "Discord" })).configs.find(c => c.key === "plugin.discord");
  assert.ok(match.description.includes(guide));
  const index = f.toolText(await f.turn(chat, "read", { path: guide }));
  assert.ok(index.includes("promi://plugin/discord/setup.md"));
  const setup = f.toolText(await f.turn(chat, "read", { path: "promi://plugin/discord/setup.md" }));
  assert.match(setup, /authorize_plugin/);
  await f.turn(chat, "write", { path: guide, content: "No" }, { error: true });
  assert.equal((await plugin()).enabled, false);
  assert.equal(requests, 0);
  const describe = () => settings({ kind: "describe", key: "plugin.discord" });
  const enable = await settings({ kind: "update", key: "plugin.discord", revision: (await describe()).revision,
    operation: "enable", input: {} }, async i => {
      assert.equal(i.kind, "confirm"); assert.match(i.title, /Discord/);
      await f.respond(i, { kind: "confirm", confirmed: true });
    });
  assert.equal(enable.status, "approved");
  await wait(plugin, p => p.enabled, "enable optional Discord");
  const tool = async (name, args, error = false) => {
    const code = `try { console.log("OK", JSON.stringify(await tools.${name}(${JSON.stringify(args)}))) }
      catch (e) { console.log("DENIED", e.message) }`;
    const output = f.toolText(await f.turn(chat, "codemode", { code }));
    if (error) { assert.match(output, /DENIED /); return output; }
    const match = /OK (.*)/.exec(output);
    assert.ok(match, output);
    const value = JSON.parse(match[1]);
    return typeof value === "string" ? JSON.parse(value) : value;
  };
  const send = (args, error) => tool("discord_send", { channel, ...args }, error);
  await writeFile(join(dir, "private-name.gif"), gif);
  await writeFile(join(dir, "shot.png"), png);
  const files = [{ path: "private-name.gif", description: "Space cat" }, { path: join(dir, "shot.png"), name: "cat.png", spoiler: true }];
  const checked = await tool("discord_check_files", { files });
  assert.deepEqual(checked.files, [{ filename: "attachment-1.gif", size: gif.length, type: "image/gif" },
    { filename: "SPOILER_cat.png", size: png.length, type: "image/png" }]);
  const { revision } = await f.ok("/app/vault/setup", "POST", { password });
  await f.ok("/app/vault/keys", "POST", { key: "discord.bot", value: secret, hosts: ["discord.com"], expectedRevision: revision });
  const keys = await f.ok("/app/vault/keys"), reference = "{{discord.bot}}";
  const authorization = await settings({ kind: "authorize_plugin", key: "plugin.discord", field: "apiKey", revision: (await describe()).revision }, async i => {
    assert.equal(i.kind, "credential_select"); assert.equal(i.details.pluginId, "discord");
    assert.deepEqual(i.details.access.hosts, ["discord.com"]);
    const { vaultId, epoch } = await f.ok("/app/vault");
    await f.respond(i, { kind: "credential_select", selection: { reference, revision: keys.revision, entryId: keys.entries[0].id },
      hostApproval: { vaultId, epoch, hosts: i.details.access.hosts } });
  });
  assert.equal(authorization.status, "approved");
  await wait(plugin, p => p.configuration.apiKey === reference, "approve private bot key");
  assert.equal((await tool("discord_link", { action: "status" })).credential, "ready");
  const outside = join(root, "outside.gif");
  await writeFile(outside, gif);
  await symlink(outside, join(dir, "link.gif"));
  await writeFile(join(dir, "wrong.gif"), png);
  await writeFile(join(dir, "huge.gif"), gif);
  await truncate(join(dir, "huge.gif"), 10 * 1024 * 1024);
  for (const path of [outside, "link.gif", "wrong.gif", "huge.gif"]) await send({ files: [files[0], { path }] }, true);
  await send({ files: [files[0], { path: "shot.png", name: "../bad.png" }] }, true);
  await send({ files: [files[1], files[1]] }, true);
  await send({ files: Array(10).fill(files[0]), html: "<p>One too many</p>" }, true);
  await send({}, true);
  assert.equal(requests, 0);
  const connected = await tool("discord_link", { action: "link", url: `https://discord.com/channels/${guild}/${channel}` });
  assert.equal(connected.linked.account.id, bot);
  assert.equal(connected.linked.channel.id, channel);
  assert.equal(posts.length, 0);
  const receipt = await send({ replyTo, files });
  assert.deepEqual(receipt.files, checked.files);
  const { payload, form } = posts[0];
  assert.deepEqual(payload.message_reference, { type: 0, channel_id: channel, message_id: replyTo, fail_if_not_exists: true });
  assert.deepEqual(payload.allowed_mentions, { parse: [], replied_user: false, users: [] });
  assert.equal(payload.content, undefined);
  assert.deepEqual(payload.attachments, [{ id: 0, filename: "attachment-1.gif", description: "Space cat" }, { id: 1, filename: "SPOILER_cat.png" }]);
  for (const [i, expected] of [gif, png].entries()) {
    const file = form.get(`files[${i}]`);
    assert.equal(file.name, checked.files[i].filename);
    assert.equal(file.type, checked.files[i].type);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), expected);
  }
  await send({ text: "Hello" });
  assert.equal(posts[1].form, null);
  await send({ text: "Demo", html: "<p>Test</p>" });
  assert.equal(posts[2].form.get("files[0]").name, "demo.html");
  missingReceipt = true;
  assert.match(await send({ files, text: "Caption" }, true), /could not verify all attachments/);
  assert.equal(posts[3].payload.content, "Caption");
  assert.equal(posts.length, 4);
} finally {
  await f?.close();
  globalThis.fetch = network;
  await rm(root, { recursive: true, force: true });
}
