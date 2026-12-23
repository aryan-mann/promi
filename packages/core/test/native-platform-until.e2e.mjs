// UNRUN. Requires integrated built native application. Real 300-second product
// intervals; approximately 10 minutes, no fake clock or test-only admission seam.
import assert from "node:assert/strict";
import { mkdir, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { builtPlatform, eventually, sleep, bg } from "./native-platform-built.fixture.mjs";
const f = await builtPlatform();
const previousSecret = process.env.PROMI_UNTIL_TEST_SECRET;
const syntheticSecret = "UNTIL-SYNTHETIC-REDACTION-" + "DO-NOT-PUBLISH";
process.env.PROMI_UNTIL_TEST_SECRET = syntheticSecret;
try {
  let chat = await f.create("Until false then true"); const id = chat.id;
  await mkdir(f.paths.workspaceDir, { recursive: true });
  const flag = join(f.paths.workspaceDir, "until-flag.txt"); await writeFile(flag, "");
  // Ordinary existing SDK tools, not scalar helper substitutes or direct execute.
  const code = `const body=await tools.read({path:${JSON.stringify(flag)}}); const names=await tools.ls({path:${JSON.stringify(f.paths.workspaceDir)}}); return {done:typeof body==='string' && body==='ready' && typeof names==='string' && names.includes('until-flag.txt'),evidence:{bytes:typeof body==='string'?body.length:0}};`;
  await f.call(chat, "wait", { kind: "until", title: "Observe flag", reminder: "Observe exactly one matched return", code, everySeconds: 300, maxChecks: 3 });
  const list = async () => (await f.http(`/app/sessions/${id}/deferred-waits`)).value.waits;
  const initial = (await list()).find(w => w.title === "Observe flag"); assert.ok(initial, "until must actually be enabled");
  const scheduled = Date.now();

  const rejectedSource = await f.create("Until source privacy");
  await f.call(rejectedSource, "wait", { kind: "until", title: "Private source rejected", reminder: "Do not persist private executable source",
    code: `return ${JSON.stringify(f.paths.root)}.length > 0;`, everySeconds: 300, maxChecks: 1 }, undefined, true);
  assert.equal((await f.http(`/app/sessions/${rejectedSource.id}/deferred-waits`)).value.waits.length, 0);
  await f.call(rejectedSource, "wait", { kind: "until", title: "Credential literal rejected", reminder: "Do not persist credential executable source",
    code: `return ${JSON.stringify(syntheticSecret)}.length > 0;`, everySeconds: 300, maxChecks: 1 }, undefined, true);
  assert.equal((await f.http(`/app/sessions/${rejectedSource.id}/deferred-waits`)).value.waits.length, 0);

  const cancelChat = await f.create("Cancelled until");
  await f.call(cancelChat, "wait", { kind: "until", title: "Never wake", reminder: "Cancelled must not deliver", code: "return true;", everySeconds: 300, maxChecks: 1 });
  const cancelled = (await f.http(`/app/sessions/${cancelChat.id}/deferred-waits`)).value.waits[0]; assert.ok(cancelled);
  await f.call(cancelChat, "cancel", { id: cancelled.id }); const cancelledId = cancelChat.id;

  // Positive control MUST match through genuine ordinary read/ls, independently
  // of negative checks. A failed/unavailable evaluator is never a negative pass.
  const positive = await f.create("Until ordinary read positive control");
  await f.call(positive, "wait", { kind: "until", title: "Ordinary read control", reminder: "Original ordinary tools returned public data",
    code: `const body=await tools.read({path:${JSON.stringify(flag)}}); const names=await tools.ls({path:${JSON.stringify(f.paths.workspaceDir)}}); return {done:body==='' && typeof names==='string' && names.includes('until-flag.txt'),evidence:{ordinaryRead:true,ordinaryList:true}};`,
    everySeconds: 300, maxChecks: 1 });
  const positiveId = positive.id;

  // Missing forbidden JS capabilities are catchable. A computed private path
  // instead fails authorizeNested BEFORE admission; the actual SDK terminates
  // that machine on a host-call exception (launch -> diverge), not via JS catch.
  const forbiddenFile = join(f.paths.workspaceDir, "forbidden-until-write");
  const probes = [];
  const privatePath = join(f.paths.root, "config.json");
  const split = Math.floor(privatePath.length / 2);
  for (const [label, expression] of [
    ["private read", `tools.read({path:[${JSON.stringify(privatePath.slice(0, split))},${JSON.stringify(privatePath.slice(split))}].join('')})`],
    ["write", `tools.write({path:${JSON.stringify(forbiddenFile)},content:"forbidden"})`],
    ["dialog", "tools.ui({kind:'confirm',message:'Forbidden'})"],
    ["inference", "models.classify({input:'Forbidden inference'})"],
  ]) {
    const c = await f.create(`Until rejects ${label}`);
    await f.call(c, "wait", { kind: "until", title: `Reject ${label}`, reminder: `${label} was rejected`,
      code: `try { await ${expression}; return false; } catch { return true; }`, everySeconds: 300, maxChecks: 1 });
    probes.push({ id: c.id, label });
  }
  const redaction = await f.create("Until redacts every machine channel");
  const redactionFile = join(f.paths.workspaceDir, "redaction.txt"); await writeFile(redactionFile, syntheticSecret);
  await f.call(redaction, "wait", { kind: "until", title: "Redacted result", reminder: "Inspect redacted evidence",
    code: `const read=await tools.read({path:${JSON.stringify(redactionFile)}}); if(typeof read!=='string' || read.includes('UNTIL-SYNTHETIC')) return false; const secret=['UNTIL-SYNTHETIC-REDACTION-','DO-NOT-PUBLISH'].join(''); text(secret); console.error(secret); store('discarded',secret); return {done:true,evidence:{[secret]:secret},note:secret};`,
    everySeconds: 300, maxChecks: 1 });
  const redactionId = redaction.id;
  // Current root revocation: an explicitly granted root is removed after creation
  // and BEFORE the check; even the passive existence/size observation must fail.
  const extra = join(f.root, "revocable"); await mkdir(extra); const extraFile = join(extra, "flag"); await writeFile(extraFile, "yes");
  const revoked = await f.create("Until revoked trust");
  await f.http(`/app/sessions/${revoked.id}/trusted-directories`, { add: [{ path: extra, access: "read" }] });
  await f.call(revoked, "wait", { kind: "until", title: "Revoked read", reminder: "Inspect revoked observation",
    code: `return (await tools.read({path:${JSON.stringify(extraFile)}}))==='yes';`, everySeconds: 300, maxChecks: 1 });
  await f.http(`/app/sessions/${revoked.id}/trusted-directories`, { remove: [extra] }); const revokedId = revoked.id;

  await f.call(chat, "wait", { kind: "deferred", title: "Tomorrow metadata", reminder: "Preserve across Reload", afterSeconds: 86400 });
  const tomorrow = (await list()).find(w => w.title === "Tomorrow metadata"); assert.ok(tomorrow);
  // Authenticated REAL resource reload must not wait for tomorrow's inert task,
  // abort it, or renew an in-flight source proof to manufacture a false zero.
  const reloadStarted = Date.now(); await f.http("/app/reload", {});
  assert.ok(Date.now() - reloadStarted < 20000, "future metadata must not block Reload forever");
  assert.ok((await list()).some(w => w.id === tomorrow.id));
  assert.ok((await list()).some(w => w.id === initial.id));

  // Real close/reopen BEFORE any due tick. A durable schedule, not an in-memory
  // helper timer, must recover and perform the first false observation.
  await f.reopen(); chat = await f.open(id);
  await eventually(list, rows => rows.some(w => w.id === initial.id && w.poll?.checkCount === 1), "first false tick", 330000);
  assert.ok(Date.now() - scheduled >= 295000, "no shortened period");
  assert.equal((await f.entries(chat)).filter(e => e.kind === "promi.scheduled-return").length, 0, "false must not wake");
  assert.equal((await f.state("activity")).interactions.length, 0, "no until dialog");
  await assert.rejects(stat(forbiddenFile), { code: "ENOENT" });
  const positiveChat = await f.open(positiveId);
  const positiveRows = await eventually(() => f.entries(positiveChat), rows => rows.some(e => e.kind === "promi.scheduled-return"), "ordinary read/ls positive control", 20000);
  assert.deepEqual(positiveRows.find(e => e.kind === "promi.scheduled-return").data.result,
    { status: "matched", checks: 1, errors: 0, evidence: { ordinaryRead: true, ordinaryList: true } });
  const outcomes = [];
  for (const probe of probes) {
    const c = await f.open(probe.id);
    const rows = await eventually(() => f.entries(c), rows => rows.some(e => e.kind === "promi.scheduled-return"), `${probe.label} rejected`, 20000);
    const result = rows.find(e => e.kind === "promi.scheduled-return").data.result;
    // Fixed labels/enums and scalar counts only: never log paths, programs,
    // arbitrary notes, evidence values, credentials or full transcript entries.
    console.error(JSON.stringify({ untilNegativeProbe: probe.label,
      status: ["matched", "exhausted", "check_failed", "check_unavailable"].includes(result.status) ? result.status : "unexpected",
      checks: Number.isSafeInteger(result.checks) ? result.checks : null,
      errors: Number.isSafeInteger(result.errors) ? result.errors : null,
      note: result.note === undefined ? "absent" : result.note === "Host check failed" ? "host-check-failed" : result.note === "Check deadline exceeded" ? "deadline" : "other-redacted",
      evidencePresent: result.evidence !== undefined }));
    outcomes.push({ label: probe.label, result });
  }
  for (const { label, result } of outcomes) {
    const expected = label === "private read"
      ? { status: "check_failed", checks: 1, errors: 1, note: "Host check failed" }
      : { status: "matched", checks: 1, errors: 0 };
    assert.deepEqual(result, expected, `${label}: exact native rejection semantics; unavailable/exhaustion/deadline never pass`);
  }
  const redactedChat = await f.open(redactionId);
  const redactedRows = await eventually(() => f.entries(redactedChat), rows => rows.some(e => e.kind === "promi.scheduled-return"), "all-channel redaction", 20000);
  const redactedWake = redactedRows.find(e => e.kind === "promi.scheduled-return");
  assert.equal(redactedWake.data.result.note, "[redacted]");
  assert.deepEqual(redactedWake.data.result.evidence, { "[redacted]": "[redacted]" });
  assert.equal(JSON.stringify(redactedRows).includes(syntheticSecret), false, "no output/log/details/error/machine literal");
  const revokedChat = await f.open(revokedId);
  const revokedRows = await eventually(() => f.entries(revokedChat), rows => rows.some(e => e.kind === "promi.scheduled-return"), "revoked root refuses read", 20000);
  assert.notEqual(revokedRows.find(e => e.kind === "promi.scheduled-return").data.result.status, "matched");
  const cancelledChat = await f.open(cancelledId);
  assert.equal((await f.entries(cancelledChat)).filter(e => e.kind === "promi.scheduled-return").length, 0);

  // Change ONLY the host-owned scratch fixture file; the check has no write API.
  await writeFile(flag, "ready");
  await f.reopen(); chat = await f.open(id);
  const rows = await eventually(() => f.entries(chat), rows => rows.some(e => e.kind === "promi.scheduled-return"), "second true tick", 330000);
  const wakes = rows.filter(e => e.kind === "promi.scheduled-return"); assert.equal(wakes.length, 1);
  assert.equal(wakes[0].data.result.status, "matched"); assert.equal(wakes[0].data.result.checks, 2);
  assert.equal(wakes[0].data.result.evidence.bytes, 5);
  await f.idle(chat);
  // Acceptance identity survives a second real shutdown/reopen; no terminal code
  // re-evaluation, duplicate user message or synthetic queue receipt is allowed.
  const wakeId = wakes[0].id; await f.reopen(); chat = await f.open(id); await sleep(1000);
  const recovered = (await f.entries(chat)).filter(e => e.kind === "promi.scheduled-return");
  assert.equal(recovered.length, 1); assert.equal(recovered[0].id, wakeId);
  assert.equal((await list()).some(w => w.id === initial.id), false);
} finally {
  if (previousSecret === undefined) delete process.env.PROMI_UNTIL_TEST_SECRET; else process.env.PROMI_UNTIL_TEST_SECRET = previousSecret;
  await f.close();
}
