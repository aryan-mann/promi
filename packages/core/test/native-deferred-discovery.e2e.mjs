// Real normal app, native tool_search/ToolTask and authenticated Reload. Only
// model responses are synthetic. No process launch, supervisor or account action.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { builtPlatform, bg } from "./native-platform-built.fixture.mjs";
const f = await builtPlatform();
try {
  const chat = await f.create("Native deferred discovery");
  const agent = await (await f.app().runtime.conversation(chat.id)).agent(bg);
  for (const name of ["cancel", "temporary_tools", "read_resource", "self_lifecycle"]) {
    assert.ok(agent.deferred.some(tool => tool.name === name), `${name} must be genuinely discoverable, not merely registered`);
    assert.equal(agent.tools.some(tool => tool.name === name), false, `${name} stays deferred until native discovery`);
  }
  const text = tool => tool.content.filter(part => part.type === "text").map(part => part.text).join("\n");
  await f.call(chat, "temporary_tools", { op: "list" });
  const status = await f.call(chat, "self_lifecycle", { action: "status" });
  assert.ok(text(status).includes('"supported":false'), "scratch app must have no actual supervisor");

  const skill = join(f.paths.skillsDir, "discovery-proof", "SKILL.md");
  await mkdir(join(f.paths.skillsDir, "discovery-proof"), { recursive: true });
  await writeFile(skill, "---\nname: discovery-proof\ndescription: Verify native resource discovery\n---\nPUBLIC_DISCOVERY_RESOURCE\n");
  await f.http("/app/reload", {});
  const resource = await f.call(chat, "read_resource", { path: skill });
  assert.ok(text(resource).includes("PUBLIC_DISCOVERY_RESOURCE"));
  const forbidden = await f.call(chat, "read_resource", { path: join(f.paths.skillsDir, "not-enabled", "SKILL.md") }, undefined, true);
  assert.equal(text(forbidden).includes("Tool read_resource is not available"), false);

  await f.call(chat, "wait", { kind: "deferred", title: "Actual cancellation", reminder: "Must not wake", afterSeconds: 86400 });
  const list = async () => (await f.http(`/app/sessions/${chat.id}/deferred-waits`)).value.waits;
  const pending = (await list()).find(wait => wait.title === "Actual cancellation"); assert.ok(pending);
  await f.call(chat, "cancel", { id: pending.id });
  assert.equal((await list()).some(wait => wait.id === pending.id), false);
  console.log("Built normal native discovery/resource/temporary-list/unsupported-supervisor/cancellation workflow completed");
} finally { await f.close(); }
