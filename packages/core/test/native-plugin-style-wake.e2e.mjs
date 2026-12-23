import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { join } from "node:path";
import { builtPlatform, eventually, sleep } from "./native-platform-built.fixture.mjs";

const f = await builtPlatform();
let release;
try {
  async function prepare(name, version = "0.0.1", native = false) {
    const source = join(f.paths.workspaceDir, name);
    await mkdir(join(source, "com.promi"), { recursive: true });
    await writeFile(join(source, "plugin.json"), JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, version,
      description: "Scratch theme and panel", extensions: { "com.promi": {
        defaultEnabled: false, stylesheet: "./com.promi/theme.css",
        contributions: [{ id: "notes", kind: "threadPanel", title: "Notes", file: "notes.txt", entry: "./com.promi/panel.html" }],
        ...(native ? { native: { contract: 1, entry: "./com.promi/entry.mjs" } } : {}),
      } },
    }));
    await writeFile(join(source, "com.promi", "theme.css"), ".composer { color: hotpink; }");
    await writeFile(join(source, "com.promi", "panel.html"), `<p>${version}</p>`);
    if (native) await writeFile(join(source, "com.promi", "entry.mjs"), `export default () => ({ name: "plugin.${name}" });`);
    await f.http("/app/plugins/lifecycle", { action: "prepare", source });
  }
  await prepare("settings-theme");
  await prepare("chat-theme");
  await prepare("mixed-theme", "0.0.1", true);
  const waiting = await f.create("Unrelated active chat");
  const held = Promise.withResolvers(), started = Promise.withResolvers();
  release = held.resolve;
  f.faux.setResponses([async () => { started.resolve(); await held.promise; return fauxAssistantMessage("Held chat finished"); }]);
  await waiting.submit("Hold this reply open");
  await Promise.race([started.promise, new Promise((_, reject) => {
    setTimeout(() => reject(new Error("Held chat did not start")), 5000).unref();
  })]);
  const styles = async () => (await f.http("/app/plugins/stylesheets")).value.stylesheets.map(x => x.plugin);
  assert.ok(!(await styles()).includes("settings-theme"));
  await f.http("/app/plugins/lifecycle", { action: "activate", plugin: "settings-theme" });
  assert.ok((await styles()).includes("settings-theme"));
  await f.http("/app/plugins/settings-theme", { preference: "disabled" }, "PATCH");
  assert.ok(!(await styles()).includes("settings-theme"));
  await f.http("/app/plugins/settings-theme", { preference: "enabled" }, "PATCH");
  assert.ok((await styles()).includes("settings-theme"));
  const panels = async () => (await f.http("/app/plugins/contributions")).value.contributions;
  const panel = async () => (await panels()).find(x => x.plugin === "settings-theme" && x.id === "notes");
  const change = action => f.http("/app/plugins/lifecycle", { action, plugin: "settings-theme" });
  const initial = await panel();
  assert.ok(initial);
  const permission = async () => (await f.http("/app/plugins/contributions/settings-theme/notes/permissions")).value;
  const bridge = `/app/sessions/${waiting.id}/plugin-pages`;
  const openPanel = async () => (await f.http(`${bridge}/settings-theme/notes/open`, {
    fingerprint: (await permission()).fingerprint, decision: "once",
  })).value.accessToken;
  const assertStale = async accessToken => assert.equal((await f.http(`${bridge}/read`, { accessToken }, "POST", {}, false)).status, 409);
  const firstGrant = await openPanel();
  assert.equal((await f.http(`${bridge}/read`, { accessToken: firstGrant })).value.absent, true);
  await f.http("/app/plugins/settings-theme", { preference: "disabled" }, "PATCH");
  await f.http("/app/plugins/settings-theme", { preference: "enabled" }, "PATCH");
  await assertStale(firstGrant);
  const secondGrant = await openPanel();
  await prepare("settings-theme", "0.0.2");
  await change("activate");
  assert.notEqual((await panel())?.generation, initial.generation);
  await assertStale(secondGrant);
  await change("rollback");
  assert.equal((await panel())?.generation, initial.generation);
  await assertStale(secondGrant);
  await change("remove");
  assert.equal(await panel(), undefined);
  assert.ok(!(await styles()).includes("settings-theme"));
  await change("restore");
  assert.equal((await panel())?.generation, initial.generation);
  const chat = await f.create("Theme builder");
  const tool = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  f.faux.setResponses([
    tool("read_tools", { tools: [{ name: "plugins" }] }),
    tool("call_tools", { tool: { name: "plugins" }, parameters: { kind: "activate", plugin: "chat-theme" } }),
    fauxAssistantMessage("Activation requested"), fauxAssistantMessage("Activation result received"),
  ]);
  await chat.submit("Activate the prepared chat theme");
  const approval = await f.card(chat).catch(async error => {
    const items = (await f.http(`/app/sessions/${chat.id}/trajectory`)).value.items;
    console.error("Scratch tool results", JSON.stringify(items.filter(x => x.role === "tool").map(x => x.content)));
    throw error;
  });
  await f.answer(approval, true);
  await eventually(() => f.entries(chat), rows => rows.some(x => x.kind === "promi.notification-review"), "plugin outcome wakes originating chat", 12_000);
  await f.idle(chat);
  const trajectory = (await f.http(`/app/sessions/${chat.id}/trajectory`)).value.items;
  const progress = trajectory.findIndex(x => x.role === "notification" && x.title === "Applying Chat Theme…");
  const result = trajectory.findIndex(x => x.role === "notification" && x.title === "Chat Theme is on");
  assert.ok(progress >= 0 && result > progress, JSON.stringify(trajectory.filter(x => x.role === "notification").map(x => x.title)));
  assert.ok(trajectory.slice(result + 1).some(x => x.role === "assistant" && x.content.some(part => part.type === "text" && part.text === "Activation result received")));
  assert.ok((await styles()).includes("chat-theme"));
  assert.ok(!(await f.entries(waiting)).some(x => x.kind === "promi.notification-review"), "only the requesting chat wakes");
  assert.ok(!(await f.entries(waiting)).some(x => JSON.stringify(x).includes("Held chat finished")), "the other chat never had to finish");
  const mixed = f.http("/app/plugins/lifecycle", { action: "activate", plugin: "mixed-theme" });
  try {
    await eventually(() => f.http("/app/plugins/lifecycle", { action: "inspect" }),
      r => r.value.plugins.some(p => p.plugin === "mixed-theme" && p.applyPending), "mixed change reports pending");
    await sleep(150);
    assert.ok(!(await styles()).includes("mixed-theme"), "CSS must not bypass the native code barrier");
  } finally { release(); await mixed; }
  await f.idle(waiting);
  assert.ok((await styles()).includes("mixed-theme"));
} finally { release?.(); await f.close(); }
