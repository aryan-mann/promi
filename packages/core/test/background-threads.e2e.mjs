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
  const workers = async (chat, input = { operation: "workers" }, error = false) => {
    const result = await call(chat, "this_thread", input, error);
    if (!error) return JSON.parse(result.content.find(c => c.type === "text").text);
  };
  const archive = (...worker_ids) => ({ operation: "archive_workers", worker_ids });
  const confirm = async (chat, input, accepted, during) => {
    const pending = workers(chat, input);
    const card = await f.card(chat);
    assert.equal(card.confirmLabel, input.operation === "archive_workers" ? "Archive" : "Restore");
    await during?.(card);
    await f.answer(card, accepted);
    return pending;
  };
  const a = await delegate("Can close", { autostart: true });
  await f.idle(a);
  const b = await delegate("Recheck me");
  const c = await delegate("Restore separately");
  const human = await delegate("Archived by person");
  await update(human.id, { archived: true });
  const other = (await f.http("/app/projects", { name: "Other project", instructions: "" })).value;
  const foreign = await f.open(other.coordinatorChatId);
  await call(foreign, "notify", { to: "new", title: "Another worker", content: "Review", project_id: other.id });
  const outsider = await find("Another worker");
  assert.deepEqual((await workers(foreign, archive(a.id))).changed, []);
  assert.deepEqual((await workers(owner, archive(outsider.id))).changed, []);
  // A background thread can belong to this project without being this coordinator's delegation.
  const otherStart = call(foreign, "notify", { to: "new", title: "Visiting worker", content: "Review", project_id: project.id });
  await f.answer(await f.card(foreign), true);
  await otherStart;
  const visitor = await find("Visiting worker");
  const scheduled = await delegate("Scheduled");
  const timer = await f.open(scheduled.id);
  f.faux.setResponses([tool("schedule", { kind: "after", title: "Check", reminder: "Come back", seconds: 7200 }), fauxAssistantMessage("Scheduled")]);
  await timer.submit("Schedule a return");
  await f.finish(timer, "schedule");
  const blocker = await f.open((await delegate("Needs review")).id);
  await call(blocker, "notify", { to: "project", event: "blocker", title: "Blocked", content: "Need a decision" });
  await f.idle(owner);
  const active = await f.open((await delegate("Waiting for input")).id);
  const waiting = call(active, "notify", { to: "new", title: "Do not start", content: "Waiting", project_id: project.id });
  const approval = await f.card(active);
  await active.submit("Queued work");
  const busy = (await workers(owner, { operation: "workers", worker_ids: [active.id] })).workers[0];
  assert.ok(busy.reasons.includes("awaiting input") && busy.reasons.includes("running"), JSON.stringify(busy));
  assert.ok(busy.queued > 0, JSON.stringify(busy));
  f.faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage("Finished queued work")));
  await f.answer(approval, false);
  await waiting;
  const worker = await f.open(a.id);
  await call(worker, "this_thread", { operation: "update", links: [{ title: "Notes", description: "Saved work", uri: "https://example.org/notes" }] });
  await workers(worker, archive(b.id), true);
  const history = (await f.entries(worker)).map(entry => entry.id);
  await workers(owner, { ...archive(a.id), title: "No combined updates" }, true);
  await workers(owner, { operation: "archive_workers" }, true);
  const preview = await workers(owner);
  assert.equal(preview.counts.archived, 1);
  assert.equal(preview.counts.foreground, preview.workers.filter(row => !row.archived && row.visibility === "foreground").length);
  assert.equal(preview.counts.background, preview.total - preview.counts.foreground - 1);
  const byId = id => preview.workers.find(w => w.id === id);
  assert.equal(byId(a.id).eligible, "archive", JSON.stringify(preview));
  assert.equal(byId(visitor.id).visibility, "background");
  assert.ok(byId(visitor.id).reasons.includes("not delegated by this coordinator"));
  assert.ok(byId(timer.id).reasons.includes("scheduled"), JSON.stringify(byId(timer.id)));
  assert.ok(byId(blocker.id).reasons.includes("blocker"), JSON.stringify(byId(blocker.id)));
  assert.deepEqual((await workers(owner, archive(timer.id, blocker.id))).changed, []);
  await call(blocker, "notify", { to: "project", event: "ready", title: "Ready", content: "Decision resolved" });
  await f.idle(owner);
  const resolved = (await workers(owner, { operation: "workers", worker_ids: [blocker.id] })).workers[0];
  assert.equal(resolved.eligible, "archive");
  assert.equal(resolved.archived, false);
  assert.equal(byId(manual.chatId).visibility, "foreground");
  assert.equal(byId(visible.id).eligible, null);
  assert.ok(byId(quiet.id).reasons.includes("human-managed"));
  assert.ok(byId(pinned.id).reasons.includes("pinned"));
  assert.ok(!byId(foreign.id) && !byId(owner.id));
  assert.equal((await confirm(owner, archive(a.id), false)).cancelled, true);
  assert.equal((await find(a.title)).archived, false);
  const cleanup = await confirm(owner, archive(a.id, b.id, c.id, pinned.id, foreign.id), true, async card => {
    const details = JSON.parse(card.details.content);
    assert.deepEqual(details.selected.map(w => w.id), [a.id, b.id, c.id]);
    await update(b.id, { pinned: true });
  });
  assert.deepEqual(cleanup.changed, [a.id, c.id]);
  assert.ok(cleanup.skipped.some(s => s.id === b.id && s.reasons.includes("pinned")));
  assert.equal((await find(a.title)).archived, true);
  assert.equal((await find(b.title)).archived, false);
  assert.equal((await f.state("chats")).chats.find(row => row.id === foreign.id).archived, false);
  await update(c.id, { archived: false });
  await update(c.id, { archived: true });
  // Simulate the previous release's product metadata, retaining the original Pi handoffs.
  const db = new DatabaseSync(f.paths.databaseFile);
  try {
    db.prepare("DELETE FROM chat_visibility WHERE chat_id IN (?, ?)").run(legacy.id, pinned.id);
    db.exec("DELETE FROM app_metadata WHERE key = 'thread_visibility_v1'");
  } finally { db.close(); }
  await f.reopen();
  const reopened = await f.open(project.coordinatorChatId);
  const undone = await confirm(reopened, { ...cleanup.undo, worker_ids: [...cleanup.undo.worker_ids, human.id] }, true);
  assert.deepEqual(undone.changed, [a.id]);
  assert.equal((await find(a.title)).archived, false);
  assert.deepEqual((await f.entries(a)).map(entry => entry.id), history);
  assert.equal((await find(a.title)).resources[0].uri, "https://example.org/notes");
  assert.equal((await find(c.title)).archived, true);
  assert.equal((await find(human.title)).archived, true);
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
