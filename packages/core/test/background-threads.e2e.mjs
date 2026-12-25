import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { builtPlatform } from "./native-platform-built.fixture.mjs";

const f = await builtPlatform();
try {
  const tool = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  async function call(chat, name, parameters, error = false) {
    f.faux.setResponses([
      tool("read_tools", { tools: [{ name }] }),
      tool("call_tools", { tool: { name }, parameters }),
      fauxAssistantMessage("Finished"), fauxAssistantMessage("Worker finished"),
    ]);
    await chat.submit(`Exercise ${name}`);
    return f.finish(chat, "call_tools", error);
  }
  const project = (await f.http("/app/projects", { name: "Visibility", instructions: "" })).value;
  const owner = await f.open(project.coordinatorChatId);
  const find = async title => (await f.state("chats")).chats.find(chat => chat.title === title);
  const update = (id, fields) => f.http(`/app/sessions/${id}`, fields, "PATCH");
  const delegate = async (title, options = {}) => {
    await call(owner, "notify", { to: "new", title, content: "Review", project_id: project.id, ...options });
    const row = await find(title);
    assert.ok(row);
    return row;
  };
  const quiet = await delegate("Quiet");
  assert.equal(quiet.visibility, "background");
  assert.equal(quiet.visibilitySetBy, "model");
  const visible = await delegate("Visible", { visibility: "foreground" });
  assert.equal(visible.visibility, "foreground");
  const change = { operation: "update", conversation_id: quiet.id, visibility: "foreground" };
  await call(owner, "this_thread", { ...change, archived: true }, true);
  await call(await f.create("Unrelated"), "this_thread", change, true);
  assert.equal((await find("Quiet")).visibility, "background");
  await call(owner, "this_thread", change);
  assert.equal((await find("Quiet")).visibility, "foreground");
  await update(quiet.id, { visibility: "background" });
  await call(owner, "this_thread", change, true);
  assert.equal((await find("Quiet")).visibilitySetBy, "user");
  assert.equal((await find("Quiet")).visibility, "background");
  const manual = await f.app().service.createProjectThread(project.id, { name: "manual", title: "Manual", goal: "Review", autostart: false });
  assert.equal((await find("Manual")).visibility, undefined);
  await assert.rejects(f.app().service.updateChat(owner.id, { visibility: "background" }));
  const legacy = await delegate("Older worker", { autostart: true });
  await f.idle(legacy);
  const fork = await f.app().service.forkChat(legacy.id, "");
  assert.equal((await find(fork.title)).visibility, undefined);
  const pinned = await delegate("Pinned worker");
  await update(pinned.id, { pinned: true });
  // Simulate the previous release's product metadata, retaining the original Pi handoffs.
  const db = new DatabaseSync(f.paths.databaseFile);
  try {
    db.prepare("DELETE FROM chat_visibility WHERE chat_id IN (?, ?)").run(legacy.id, pinned.id);
    db.exec("DELETE FROM app_metadata WHERE key = 'thread_visibility_v1'");
  } finally { db.close(); }
  await f.reopen();
  assert.equal((await find("Older worker")).visibility, "background");
  assert.equal((await find("Pinned worker")).visibility, undefined);
  assert.equal((await find(fork.title)).visibility, undefined);
  assert.equal((await find("Manual")).visibility, undefined);
  assert.equal((await find("Visible")).visibility, "foreground");
  assert.equal((await find("Quiet")).visibilitySetBy, "user");
  await update(manual.chatId, { visibility: "background" });
  await update(legacy.id, { visibility: "foreground" });
  await f.reopen();
  assert.equal((await find("Older worker")).visibility, "foreground");
  assert.equal((await find("Manual")).visibility, "background");
} finally { await f.close(); }
