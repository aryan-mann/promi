import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { legacyServer } from "./fixtures/eliciting-mcp-server.mjs";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-mcp-forms-")));
process.env.HOME = root;
const { acceptance, wait } = await import("./native-mcp-acceptance-support.mjs");
const { fauxAssistantMessage, fauxToolCall } = await import("@promi/runtime/models");
const server = await legacyServer();
const fixture = fileURLToPath(new URL("./fixtures/eliciting-mcp-server.mjs", import.meta.url));
const code = (service, label) => {
  const name = `mcp__s${createHash("sha256").update(service).digest("hex").slice(0, 15)}__ask`;
  return `console.log(await tools.${name}({label:${JSON.stringify(label)}}));`;
};
let f;
try {
  f = await acceptance(root);
  const legacy = { url: server.url, protocolVersion: "legacy", auth: false };
  await writeFile(f.paths.mcpFile, JSON.stringify({ mcpServers: { legacy,
    modern: { command: process.execPath, args: [fixture, "--modern-stdio"], protocolVersion: "2026-07-28" } } }), { mode: 0o600 });
  await f.during(() => f.ok("/app/reload", "POST"));
  for (const name of ["legacy", "modern"]) await f.ok(`/app/connections/${name}/enabled`, "POST", { enabled: true });
  assert.deepEqual((await f.state("settings")).connections.map(row => [row.name, row.status]), [["legacy", "connected"], ["modern", "connected"]]);
  const a = await f.view(), b = await f.view();
  const prompt = (chat, match) => wait(async () => (await f.state("activity")).interactions.find(i => i.sessionId === chat.id && match(i)),
    Boolean, `form in ${chat.id}`);
  const answer = (i, value) => f.respond(i, { kind: "select", value });
  const toolStep = label => fauxAssistantMessage(fauxToolCall("codemode", { code: code("legacy", label) }, { id: label }), { stopReason: "toolUse" });
  f.faux.setResponses([toolStep("alpha"), toolStep("beta"), fauxAssistantMessage("Beta finished"), fauxAssistantMessage("Alpha finished")]);
  const first = a.submit("Choose for alpha");
  const aStart = await prompt(a, i => i.title.includes("Calendar for alpha?"));
  const second = b.submit("Choose for beta");
  const bStart = await prompt(b, i => i.title.includes("Calendar for beta?"));
  server.unsolicited();
  await wait(() => server.replies, rows => rows.some(r => r.label === "orphan" && r.action === "cancel"), "unowned callback cancelled");
  await f.respond(bStart, { kind: "cancel" });
  await wait(() => f.trajectory(b), t => t.items.some(i => i.role === "tool" && f.toolText(i).includes("beta cancel")), "second chat cancellation");
  await answer(aStart, "Continue");
  await answer(await prompt(a, i => i.options?.includes("Work")), "Work");
  await answer(await prompt(a, i => i.options?.includes("Submit")), "Submit");
  await Promise.all([first, second]);
  for (const [chat, completion] of [[a, "Alpha finished"], [b, "Beta finished"]]) {
    await wait(() => chat.state.transcript, items => items.some(item => item.role === "assistant" && item.status === "complete" &&
      item.content.some(block => block.type === "text" && block.text === completion)), completion);
  }
  await wait(() => f.trajectory(a), t => t.items.some(i => i.role === "tool" && f.toolText(i).includes("alpha accept Work")), "first chat result");
  assert.deepEqual(server.replies.filter(r => r.label !== "orphan"), [
    { label: "beta", action: "cancel", value: undefined }, { label: "alpha", action: "accept", value: "Work" },
  ]);
  const modern = await f.turn(b, "codemode", { code: code("modern", "stdio") }, { handle: async i => {
    assert.equal(i.sessionId, b.id);
    const choice = ["Continue", "Personal", "Yes", "Submit"].find(option => i.options.includes(option));
    assert.ok(choice, "Expected a consent, calendar, reminder, or review prompt");
    await answer(i, choice);
  } });
  assert.match(f.toolText(modern), /stdio accept Personal/);
  const refused = await f.turn(b, "codemode", { code: code("legacy", "free-text") });
  assert.match(f.toolText(refused), /free-text error/);
  await f.turn(a, "codemode", { code: code("legacy", "retired") }, { error: true, handle: async i => {
    assert.equal(i.sessionId, a.id);
    assert.ok(i.title.includes("Calendar for retired?"));
    await writeFile(f.paths.mcpFile, JSON.stringify({ settings: { elicitation: false }, mcpServers: { legacy } }));
    await wait(() => f.state("activity"), state => !state.interactions.some(p => p.id === i.id), "revoked form is dismissed");
    const late = await f.raw(`/app/interactions/${i.id}/respond`, "POST", { interactionId: i.id, kind: "select", value: "Continue" });
    assert.ok(late.status >= 400);
  } });
  assert.ok(!server.replies.some(r => r.label === "retired" && r.action === "accept"));
  // The same definition stays turned on across a Reload, without asking.
  await f.during(() => f.ok("/app/reload", "POST"));
  assert.ok(server.capabilities[0].elicitation.form);
  assert.equal(server.capabilities.at(-1).elicitation, undefined);
  console.log("Concurrent HTTP and request-bound stdio elicitations passed, including revocation and opt-out.");
} finally {
  await f?.close(); await server.close(); await rm(root, { recursive: true, force: true });
}
