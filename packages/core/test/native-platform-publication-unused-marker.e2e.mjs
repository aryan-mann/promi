// UNRUN. Real built application, native SDK, HTTP Reload, and wall clock.
// No tick acceleration, direct tool invocation, synthetic leases or fake idle.
import assert from "node:assert/strict";
import { builtPlatform, eventually, bg } from "./native-platform-built.fixture.mjs";

const f = await builtPlatform();
try {
  const chat = await f.create("Publication with genuine unused auxiliary markers");
  await f.call(chat, "wait", { kind: "until", title: "Future until metadata",
    reminder: "Must survive Reload without checking early", code: "return false;",
    everySeconds: 300, maxChecks: 2 });
  await f.call(chat, "wait", { kind: "deferred", title: "Tomorrow metadata",
    reminder: "Must not be revoked to make Reload idle", afterSeconds: 86400 });

  const read = () => f.app().runtime.engine.inspect(bg);
  const before = await eventually(read, value => value.submissions.length === 0 && value.tasks.length === 2 &&
    value.tasks.every(({ record, state }) => record.kind === "promi.scheduled-return" && state.kind === "sleeping"),
    "whole-app native schedule sleep");
  for (const { record, state } of before.tasks) {
    assert.equal(record.owner, undefined);
    assert.equal(record.background, true);
    assert.equal(record.abortRequested, false);
    assert.equal(record.modelOperation?.used, false, "exercise actual SDK auxiliary marker, not marker-free fixture");
    assert.equal(record.modelOperation.accepted, undefined);
    assert.equal(record.state.checkpoint.phase, "prepare");
    assert.equal(record.state.checkpoint.checks, 0);
    assert.ok(state.until > Date.now() + 120000, "Reload must finish before the first genuine due tick");
  }
  const waitsPath = `/app/sessions/${chat.id}/deferred-waits`;
  const waitsBefore = (await f.http(waitsPath)).value.waits;
  assert.equal(waitsBefore.length, 2);
  const started = Date.now();
  await f.http("/app/reload", {});
  assert.ok(Date.now() - started < 20000, "unused markers must not trigger the 120-second drain timeout");
  const after = await read();
  assert.equal(after.submissions.length, 0);
  assert.equal(after.tasks.length, before.tasks.length, "a cohort is not whole-app quiescence");
  for (const { record, state } of before.tasks) {
    const live = after.tasks.find(item => item.record.id === record.id);
    assert.ok(live, "same accepted native task survives publication");
    assert.deepEqual(live.record, record, "no revocation, rescheduling, marker clearing or deadline mutation");
    assert.deepEqual(live.state, state);
  }
  const waitsAfter = (await f.http(waitsPath)).value.waits;
  assert.deepEqual(waitsAfter.map(row => row.id).sort(), waitsBefore.map(row => row.id).sort());
  assert.equal((await f.entries(chat)).filter(entry => entry.kind === "promi.scheduled-return").length, 0);
} finally { await f.close(); }
