// promi.confirm and promi.interactive through the compiled core: a native plugin tool asks the
// person in the calling chat, gets yes or no, and an unanswered prompt times out as a no.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-plugin-confirm-")));
process.env.HOME = root;
const plugins = join(root, "plugins"), plugin = join(plugins, "asker");
await mkdir(join(plugin, "com.promi"), { recursive: true });
await writeFile(join(plugin, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  name: "asker", description: "Asks before acting", extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/entry.mjs" } } } }));
await writeFile(join(plugin, "com.promi", "entry.mjs"), `
import { defineExtension, defineTool } from "@promi/runtime/plugins";
import { schema } from "@promi/runtime/native";
export default host => defineExtension({ name: "plugin.asker", tools: [defineTool({
  name: "asker_go", description: "Ask, then report the answer.", replay: "unsafe", executionMode: "sequential",
  parameters: schema.obj({ timeoutSeconds: schema.opt(schema.num()) }),
  async execute(input, api, context) {
    const reachable = await host.call(api, "promi.interactive", null, context);
    const reply = await host.call(api, "promi.confirm", { title: "Go ahead?", message: "The fixture wants to act.", confirmLabel: "Go",
      ...(input.timeoutSeconds ? { timeoutSeconds: input.timeoutSeconds } : {}) }, context);
    return { output: [{ type: "text", text: "ASKER " + JSON.stringify({ reachable, reply }) }] };
  } })] });
`);
process.env.PROMI_PLUGIN_DIRS = plugins;
const { acceptance } = await import("./native-mcp-acceptance-support.mjs");
let f;
try {
  f = await acceptance(root);
  // Turning it on in Settings is the approval: no code prompt.
  await f.during(() => f.ok("/app/plugins/asker", "PATCH", { preference: "enabled" }), async interaction => { throw new Error(`Unexpected ${interaction.title}`); });
  await f.during(() => f.ok("/app/reload", "POST"), async interaction => { throw new Error(`Unexpected ${interaction.title}`); });
  const row = (await f.state("settings")).plugins.find(p => p.id === "asker");
  assert.equal(row?.enabled, true, JSON.stringify(row));
  const chat = await f.view();
  const ask = (answer, args = {}) => f.turn(chat, "codemode", { code: `console.log(await tools.asker_go(${JSON.stringify(args)}));` }, { handle: async interaction => {
    if (interaction.title.startsWith("Allow ")) return f.respond(interaction, { kind: "confirm", confirmed: true }); // tool permission
    assert.equal(interaction.title, "asker: Go ahead?");
    assert.equal(interaction.confirmLabel, "Go");
    if (answer !== undefined) await f.respond(interaction, { kind: "confirm", confirmed: answer });
  } });
  const result = async (...args) => JSON.parse(/ASKER (.*)/.exec(f.toolText(await ask(...args)))[1]);
  assert.deepEqual(await result(true), { reachable: { interactive: true }, reply: { confirmed: true, interactive: true } });
  assert.deepEqual(await result(false), { reachable: { interactive: true }, reply: { confirmed: false, interactive: true } });
  assert.deepEqual(await result(undefined, { timeoutSeconds: 1 }), { reachable: { interactive: true }, reply: { confirmed: false, interactive: true } });
  console.log("native plugin confirm e2e passed");
} finally {
  await f?.close();
  await rm(root, { recursive: true, force: true });
}
