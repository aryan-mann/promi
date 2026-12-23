// Built scratch core + native tool + renderer HTTP confirmations. Controlled
// local supervisor implements ONLY the enqueue protocol, never process operations.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { lifecyclePrepareRequestSchema, lifecycleConfirmRequestSchema, lifecycleCancelRequestSchema } from "../../protocol/src/lifecycle.ts";
import { fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { builtPlatform, eventually } from "./native-platform-built.fixture.mjs";
const key = randomUUID(); let generation = "test-build-A", job = null, confirmations = 0;
const preparations = new Map(), queue = [], requests = [];
const status = () => ({ supported: true, generation, rollbackAvailable: true, job });
const server = createServer(async (request, response) => {
  const send = (code, value) => { response.writeHead(code, { "Content-Type": "application/json" }); response.end(JSON.stringify(value)); };
  if (request.headers["x-promi-lifecycle-key"] !== key) return send(401, { error: "unauthorized" });
  try {
    requests.push(request.url);
    if (request.url === "/status?boundedDrain=1" && request.method === "GET") return send(200, { ...status(), boundedDrainAvailable: true });
    if (request.url === "/status" && request.method === "GET") return send(200, status());
    assert.equal(request.method, "POST"); let body = "";
    for await (const chunk of request) { body += chunk.toString(); if (body.length > 8192) throw new Error("bounded body"); }
    const value = JSON.parse(body);
    if (request.url === "/prepare") {
      const input = lifecyclePrepareRequestSchema.parse(value);
      if (input.expectedGeneration !== generation) return send(409, { error: "stale generation" });
      const confirmation = randomUUID(); preparations.set(confirmation, { ...input });
      return send(200, { ...input, confirmation });
    }
    if (request.url === "/confirm") {
      confirmations++; const input = lifecycleConfirmRequestSchema.parse(value);
      const preparation = preparations.get(input.confirmation); preparations.delete(input.confirmation);
      if (!preparation || preparation.expectedGeneration !== generation) return send(409, { error: "stale preparation" });
      if (!queue.some(item => item.requestId === input.requestId)) queue.push({ ...preparation, requestId: input.requestId });
      const at = new Date().toISOString(); job = { id: randomUUID(), action: preparation.action, phase: "draining", createdAt: at, updatedAt: at, logs: [] };
      return send(200, status());
    }
    if (request.url === "/cancel") {
      const input = lifecycleCancelRequestSchema.parse(value);
      if (!job || job.id !== input.jobId) return send(409, { error: "stale job" });
      job = { ...job, phase: "cancelled", updatedAt: new Date().toISOString() }; return send(200, status());
    }
    return send(404, { error: "unknown route" });
  } catch { return send(400, { error: "invalid request" }); }
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
const address = server.address(); assert.ok(address && typeof address === "object");
let f;
try {
  f = await builtPlatform({ supervisorControl: { url: `http://127.0.0.1:${address.port}`, key } });
  let chat = await f.create("Lifecycle owner");
  const tool = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  async function begin(kind, jobId) {
    f.faux.setResponses([
      tool("read_tools", { tools: [{ name: "app" }] }),
      tool("call_tools", { tool: { name: "app" }, parameters: { kind, jobId } }),
      fauxAssistantMessage("Pending"), fauxAssistantMessage("Received outcome"),
    ]);
    await chat.submit(`Request ${kind}`);
    return f.card(chat);
  }
  async function request(kind, approved, jobId) {
    await f.answer(await begin(kind, jobId), approved);
    await f.finish(chat, "call_tools");
  }
  await request("restart", false); assert.equal(queue.length, 0); assert.equal(confirmations, 0);
  await request("restart", true); assert.equal(queue.length, 1); assert.equal(job.phase, "draining");
  // Completion was never claimed and the controlled peer never restarts anything.
  assert.equal(queue[0].action, "restart"); assert.equal(job.action, "restart");
  await request("cancel", true, job.id); assert.equal(job.phase, "cancelled");
  job = null;

  const staleGeneration = await begin("rebuild");
  generation = "test-build-B";
  await f.answer(staleGeneration, true); await f.finish(chat, "call_tools", true); assert.equal(queue.length, 1);
  assert.equal(confirmations, 1, "stale approval must not reach confirmation");

  // A genuine product role change revokes retained source BEFORE the HTTP side
  // effect, independently of the peer's own generation/nonce checks.
  const staleRole = await begin("restart");
  const project = (await f.http("/app/projects", { name: "Role mutation", instructions: "No work" })).value;
  await f.app().service.moveChatToProject(chat.id, project.id);
  const staleReply = await f.answer(staleRole, true, false);
  assert.equal(staleReply.status, 409); assert.match(staleReply.value.error, /no longer waiting/u);
  await f.finish(chat, "call_tools", true);
  assert.equal(confirmations, 1); assert.equal(queue.length, 1);
  assert.equal(JSON.stringify(await f.entries(chat)).includes(key), false, "private host control key never enters transcript");
  assert.ok(requests.includes("/confirm"));

  const unrelated = chat.id;
  chat = await f.create("Rebuild requester");
  const owner = chat.id;
  const reviews = entries => entries.filter(e => e.kind === "promi.notification-review");
  async function expectResult(title, count) {
    await eventually(() => f.entries(chat), rows => reviews(rows).length >= count, title, 12_000);
    await f.idle(chat);
    const entries = await f.entries(chat);
    assert.equal(reviews(entries).length, count);
    assert.equal(entries.filter(e => e.kind === "promi.notification" && e.data?.title === title).length, 1);
    assert.ok(!JSON.stringify(entries).includes(key));
  }
  await request("rebuild", true);
  assert.equal(queue.length, 2);
  assert.equal(reviews(await f.entries(chat)).length, 0);
  // Preserve the SQLite profile, discard the process-local reporter. The new core can resume
  // while the supervisor is still publishing; neither restart nor generation proves success.
  generation = "test-build-C";
  job = { ...job, phase: "publishing" };
  await f.reopen(); chat = await f.open(owner);
  assert.equal(reviews(await f.entries(chat)).length, 0);
  job = { ...job, phase: "succeeded" };
  await expectResult("Rebuild complete", 1);
  const trajectory = (await f.http(`/app/sessions/${owner}/trajectory`)).value.items;
  assert.ok(trajectory.some(e => e.role === "assistant" && e.content.some(p => p.text === "Recovered wake handled")));
  await f.reopen(); chat = await f.open(owner);
  assert.equal(reviews(await f.entries(chat)).length, 1);
  assert.equal(reviews(await f.entries(await f.open(unrelated))).length, 0);
  assert.equal(confirmations, 2, "receipt recovery never resubmits the change");
  await request("rebuild", true);
  job = { ...job, phase: "failed", error: "fixture diagnostics not for chat" };
  await expectResult("Rebuild failed", 2);
  assert.ok(!JSON.stringify(await f.entries(chat)).includes("fixture diagnostics not for chat"));
  await request("rebuild", true);
  job = { ...job, phase: "cancelled" };
  await expectResult("Rebuild cancelled", 3);
  await request("rebuild", true);
  job = { ...job, id: randomUUID(), phase: "succeeded" };
  await expectResult("Rebuild result unavailable", 4);
  assert.equal(confirmations, 5);
} finally {
  await f?.close(); await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
