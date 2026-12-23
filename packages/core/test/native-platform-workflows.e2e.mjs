// UNRUN. Built authenticated HTTP/ChatClient + genuine native service/tasks.
import assert from "node:assert/strict";
import { builtPlatform, eventually, sleep } from "./native-platform-built.fixture.mjs";
const f = await builtPlatform();
try {
  let chat = await f.create(); const callerId = chat.id;
  const project = (await f.http("/app/projects", { name: "Platform project", instructions: "Report actual results" })).value;
  const batch = { kind: "create", chats: [{ title: "Confirmed thread", initial_user_message: "Do not start yet", autostart: false, projectId: project.id }] };
  await f.call(chat, "threads_write", batch, false);
  assert.equal((await f.client().listSessions()).filter(row => row.sessionName === "Confirmed thread").length, 0);
  await f.call(chat, "threads_write", batch, true);
  const target = (await f.client().listSessions()).find(row => row.sessionName === "Confirmed thread"); assert.ok(target);
  assert.ok((await f.state("bootstrap")).projectThreads.some(t => t.chatId === target.id && t.projectId === project.id));
  await f.call(chat, "notify", { to: "chat", chat_id: target.id, title: "Platform update", summary: "The build is ready.", content: "Attributed durable update", urgent: false });
  const targetTrajectory = (await f.http(`/app/sessions/${target.id}/trajectory`)).value;
  assert.ok(targetTrajectory.items.some(i => i.role === "notification" && i.summary === "The build is ready." && i.content === ""));
  assert.equal(JSON.stringify(targetTrajectory).includes("Attributed durable update"), false);

  // Source role changes while a genuine confirmation is pending. The old approval
  // cannot authorize the new project member, even when the proposed batch is unchanged.
  const staleBatch = { kind: "create", chats: [{ title: "Stale must not exist", initial_user_message: "No work", autostart: false }] };
  await f.begin(chat, "threads_write", staleBatch); const stale = await f.card(chat);
  // Project moves are the genuine public application service operation; the
  // unrelated session-info PATCH intentionally does not accept organization data.
  await f.app().service.moveChatToProject(callerId, project.id);
  const staleReply = await f.answer(stale, true, false);
  assert.equal(staleReply.status, 409); assert.match(staleReply.value.error, /no longer waiting/u);
  await f.finish(chat, "threads_write", true);
  assert.equal((await f.client().listSessions()).some(row => row.sessionName === "Stale must not exist"), false);
  await f.app().service.moveChatToProject(callerId, null);

  await f.call(chat, "wait", { kind: "seconds", seconds: 2 });
  await f.call(chat, "wait", { kind: "deferred", title: "Due return", reminder: "Exactly one durable wake", afterSeconds: 2 });
  await f.reopen(); chat = await f.open(callerId);
  await eventually(() => f.entries(chat), rows => rows.filter(e => e.kind === "promi.scheduled-return").length === 1, "recovered deferred return");
  await f.idle(chat); assert.equal((await f.entries(chat)).filter(e => e.kind === "promi.scheduled-return").length, 1);

  const definition = { name: "Platform automation", prompt: "Return a short result", trigger: { kind: "manual" },
    model: { provider: f.faux.provider.id, id: f.faux.getModel().id }, thinkingLevel: "off", runVisibility: "listed" };
  await f.call(chat, "automations_write", { kind: "create", confirmationSummary: "Create one manual workflow", automation: definition }, true);
  let automation = (await f.state("automations")).automations.find(a => a.name === definition.name); assert.ok(automation);
  // A different HUMAN edit invalidates the model's revision-bound trigger approval.
  await f.begin(chat, "automations_trigger", { id: automation.id }); const approval = await f.card(chat);
  await f.http(`/app/automations/${automation.id}`, { prompt: "Human replaced the instructions" }, "PATCH", { "If-Match": `"${automation.revision}"` });
  await f.answer(approval, true); await f.finish(chat, "automations_trigger", true);
  assert.equal((await f.state("automations")).runs.filter(r => r.automationId === automation.id).length, 0);
  await f.call(chat, "automations_trigger", { id: automation.id }, true);
  const completed = await eventually(() => f.state("automations"), s => s.runs.some(r => r.automationId === automation.id && r.status === "completed"), "independent automation run");
  const run = completed.runs.find(r => r.automationId === automation.id); assert.notEqual(run.sessionId, callerId);
  assert.ok((await f.http(`/app/sessions/${run.sessionId}/trajectory`)).value.items.some(i => i.role === "assistant"));

  // Real Croner, real wall clock, existing manager and native executor. One trigger
  // at the next UTC minute; disable through human HTTP immediately after admission.
  // The long (minute) cadence leaves ample time to disable without a second tick.
  await f.call(chat, "automations_write", { kind: "create", confirmationSummary: "One bounded real cron workflow",
    automation: { ...definition, name: "Real cron", trigger: { kind: "schedule", cron: "* * * * *", timezone: "UTC" } } }, true);
  const cron = (await f.state("automations")).automations.find(a => a.name === "Real cron"); assert.ok(cron);
  const withCron = await eventually(() => f.state("automations"), s => s.runs.some(r => r.automationId === cron.id), "real cron admitted", 75000);
  const currentCron = withCron.automations.find(a => a.id === cron.id);
  await f.http(`/app/automations/${cron.id}`, { enabled: false }, "PATCH", { "If-Match": `"${currentCron.revision}"` });
  await eventually(() => f.state("automations"), s => s.runs.some(r => r.automationId === cron.id && r.status === "completed"), "cron native run finished");
  const count = (await f.state("automations")).runs.filter(r => r.automationId === cron.id).length; assert.equal(count, 1);
  await f.reopen(); chat = await f.open(callerId); await sleep(1000);
  assert.equal((await f.state("automations")).runs.filter(r => r.automationId === cron.id).length, count, "no missed cron replay on reopen");
} finally { await f.close(); }
