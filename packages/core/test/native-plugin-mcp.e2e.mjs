// A plugin's own MCP server, through the compiled core: listed off, turned on in Settings without
// the per-reload prompt, reachable from a chat, and gone with the plugin.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-plugin-mcp-")));
process.env.HOME = root;
const plugins = join(root, "plugins"), plugin = join(plugins, "ref");
const fixture = fileURLToPath(new URL("./fixtures/reference-mcp-server.mjs", import.meta.url));
await mkdir(plugin, { recursive: true });
await writeFile(join(plugin, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  name: "ref", description: "Reference MCP plugin", extensions: { "com.promi": { defaultEnabled: true } } }));
await writeFile(join(plugin, "mcp.json"), JSON.stringify({ mcpServers: { echo: { command: process.execPath, args: [fixture],
  env: { REFERENCE_MCP_CALLS: join(root, "calls.jsonl") }, approveTools: ["echo"] } } }));
process.env.PROMI_PLUGIN_DIRS = plugins;
const { acceptance, wait } = await import("./native-mcp-acceptance-support.mjs");
const echo = server => `mcp__s${createHash("sha256").update(server).digest("hex").slice(0, 15)}__echo`;
let f;
try {
  f = await acceptance(root);
  await f.ok("/app/reload", "POST"); // No prompt: the plugin's server is off.
  const rows = async () => (await f.state("settings")).connections.map(row => [row.name, row.plugin, row.status]);
  assert.deepEqual(await rows(), [["ref__echo", "ref", "disabled"]]);
  assert.equal(JSON.parse(await readFile(join(f.paths.root, "plugin-runtime", "mcp", "ref.json"), "utf8")).mcpServers.ref__echo.command, process.execPath);
  assert.deepEqual(await f.ok("/app/connections/ref__echo/enabled", "POST", { enabled: true }), { enabled: true });
  assert.deepEqual(await rows(), [["ref__echo", "ref", "connected"]]);
  const chat = await f.view();
  const result = await f.turn(chat, "codemode", { code: `console.log(await tools.${echo("ref__echo")}({text: "FROM_PLUGIN"}));` }, { handle: async interaction => {
    assert.equal(interaction.title, "Allow ref__echo / echo?");
    await f.respond(interaction, { kind: "confirm", confirmed: true });
  } });
  assert.match(f.toolText(result), /REFERENCE_ECHO:FROM_PLUGIN/);
  // A supervised start begins paused; the turned-on server connects once it resumes, without a Reload.
  const lifecycleKey = "plugin-mcp-lifecycle-key";
  await f.reopen({ startPaused: true, lifecycleKey });
  const drain = paused => fetch(`${f.app().connection.httpOrigin}/app/lifecycle/drain`, { method: "POST",
    headers: { authorization: `Bearer ${f.app().connection.token}`, "x-promi-lifecycle-key": lifecycleKey, "content-type": "application/json" },
    body: JSON.stringify({ paused }) });
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.notDeepEqual(await rows(), [["ref__echo", "ref", "connected"]], "paused start does not connect");
  assert.equal((await drain(false)).status, 200);
  await wait(rows, value => JSON.stringify(value) === JSON.stringify([["ref__echo", "ref", "connected"]]), "connect after resume");
  // Turning the plugin off removes its server.
  await f.ok("/app/plugins/ref", "PATCH", { preference: "disabled" });
  await wait(rows, value => value.length === 0, "plugin server removal");
  await assert.rejects(readFile(join(f.paths.root, "plugin-runtime", "mcp", "ref.json")), { code: "ENOENT" });
  console.log("native plugin MCP e2e passed");
} finally {
  await f?.close();
  await rm(root, { recursive: true, force: true });
}
