// Plugin code approval through the compiled core: nothing ever prompts. A plugin with code
// stays off until the person turns it on in Settings, that approval is saved for the exact code,
// and approved plugins load again at the next start without a Reload. Changed code, or turning
// the plugin off, needs a fresh turn-on.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-plugin-startup-")));
process.env.HOME = root;
const plugins = join(root, "plugins"), plugin = join(plugins, "greeter");
const entry = word => `
import { defineExtension, defineTool } from "@promi/runtime/plugins";
import { schema } from "@promi/runtime/native";
export default () => defineExtension({ name: "plugin.greeter", tools: [defineTool({
  name: "greeter_hi", description: "Say hi.", replay: "safe", parameters: schema.obj({}),
  async execute() { return { output: [{ type: "text", text: ${JSON.stringify(word)} }] }; } })] });
`;
await mkdir(join(plugin, "com.promi"), { recursive: true });
await writeFile(join(plugin, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  name: "greeter", description: "Says hi", extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/entry.mjs" } } } }));
await writeFile(join(plugin, "com.promi", "entry.mjs"), entry("hi"));
process.env.PROMI_PLUGIN_DIRS = plugins;
const { acceptance, wait } = await import("./native-mcp-acceptance-support.mjs");
const noPrompt = async interaction => { throw new Error(`Unexpected prompt: ${interaction.title}`); };
let f;
try {
  f = await acceptance(root);
  const row = async () => (await f.state("settings")).plugins.find(p => p.id === "greeter");
  const loaded = () => wait(row, p => p?.status !== "installing" && !p?.message?.includes("finishes starting"), "startup plugin load");

  // On by default but never approved: shown as simply off, with no prompt anywhere.
  await f.during(() => f.ok("/app/reload", "POST"), noPrompt);
  assert.deepEqual(await loaded().then(p => ({ enabled: p.enabled, status: p.status, message: p.message })), { enabled: false, status: "disabled", message: undefined });

  // Turning it on in Settings just turns it on, and saves the approval.
  await f.during(() => f.ok("/app/plugins/greeter", "PATCH", { preference: "enabled" }), noPrompt);
  assert.equal((await wait(row, p => p?.enabled, "turned on")).enabled, true);
  const approvals = JSON.parse(await readFile(join(f.paths.root, "plugin-code-approvals.json"), "utf8"));
  assert.deepEqual(Object.keys(approvals.plugins), ["greeter"]);

  // Restart: approved code loads on its own, without Reload.
  await f.reopen();
  assert.equal((await wait(row, p => p?.enabled, "approved plugin loads at startup")).enabled, true);

  // Changed code isn't covered by the old approval: off again until turned on.
  await writeFile(join(plugin, "com.promi", "entry.mjs"), entry("hello"));
  await f.reopen();
  const changed = await loaded();
  assert.equal(changed.enabled, false, JSON.stringify(changed));
  await f.during(() => f.ok("/app/plugins/greeter", "PATCH", { preference: "enabled" }), noPrompt);
  assert.equal((await wait(row, p => p?.enabled, "re-approved")).enabled, true);

  // Turning it off forgets the approval.
  await f.ok("/app/plugins/greeter", "PATCH", { preference: "disabled" });
  assert.deepEqual(JSON.parse(await readFile(join(f.paths.root, "plugin-code-approvals.json"), "utf8")).plugins, {});
  console.log("native plugin startup approval e2e passed");
} finally {
  await f?.close();
  await rm(root, { recursive: true, force: true });
}
