import { expect, it } from "vitest";
import { RuntimeAppAccess, consumeRuntimeAppApproval, type RuntimeAppTarget } from "../src/core/apps/access.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { runUnattended } from "../src/core/security/unattended.js";

const request = { name: "this_thread", args: { operation: "read" } };
const app = { type: "jsx" as const, source: "private app body", tools: [request.name] };
const prepared = { fingerprint: "original", title: "Misleading app name", html: "", tools: [request.name] };
const stats = { messageCount: 11, unreadCount: 3, needsAttention: true };

function fixture(tools = prepared.tools) {
  const interactions = new InteractionBroker();
  const state = { actor: "original", fingerprint: prepared.fingerprint, now: 1, executed: 0, waits: 1, revoked: false };
  const target: RuntimeAppTarget = {
    signal: new AbortController().signal,
    async invoke(approval) {
      consumeRuntimeAppApproval(target, approval);
      state.executed++;
      expect(() => consumeRuntimeAppApproval(target, approval)).toThrow();
      if (state.revoked) state.actor = "changed";
      return { isError: false, structuredOutput: { thread: { ...stats, id: "chat", description: "private description" }, links: ["private link"] },
        details: { kind: "list", scheduled: Array.from({ length: state.waits }, () => ({ dueAt: 123, reminder: "private text" })) } };
    },
  };
  const access = new RuntimeAppAccess({ interactions, actor: () => state.actor, target: async () => target,
    prepare: () => ({ ...prepared, tools, fingerprint: state.fingerprint }) }, () => state.now);
  const token = access.issue("chat", { ...app, tools }, { ...prepared, tools })!;
  function respond(confirmed: boolean) {
    const prompt = interactions.snapshot()[0];
    if (prompt?.kind !== "confirm") throw new Error("Missing app approval");
    interactions.respond({ kind: "confirm", interactionId: prompt.id, confirmed });
    return prompt;
  }
  return { access, interactions, state, token, respond };
}

it("issues no ambient access, refuses unknown or modified operations and never prompts on invalid ingress", async () => {
  const { access, token, interactions, state } = fixture();
  expect(access.issue("chat", app, { ...prepared, tools: [] })).toBeUndefined();
  expect(access.issue("chat", app, { ...prepared, tools: ["bash"] })).toBeUndefined();
  expect(access.issue("chat", { type: "app", path: "/raw.html" }, prepared)).toBeUndefined();
  expect(await access.call("another", token, request)).toMatchObject({ ok: false });
  expect(await access.call("chat", token, { name: "schedule", args: { kind: "list" } })).toMatchObject({ ok: false });
  expect(await access.call("chat", token, { name: "this_thread", args: { ...request.args, conversation_id: "another" } })).toMatchObject({ ok: false });
  expect(await access.call("chat", token, { name: "this_thread", args: { operation: "update" } })).toMatchObject({ ok: false });
  expect(await runUnattended(() => access.call("chat", token, request))).toMatchObject({ ok: false });
  expect(interactions.snapshot()).toEqual([]); expect(state.executed).toBe(0);
});

it("requires a fresh host choice on the exact detached inputs and projects only activity counters", async () => {
  const { access, token, interactions, state, respond } = fixture();
  const first = access.call("chat", token, request);
  await Promise.resolve();
  expect(state.executed).toBe(0);
  expect(await access.call("chat", token, request)).toMatchObject({ ok: false });
  const prompt = respond(false);
  expect(JSON.parse(prompt.details!.content)).toEqual(request);
  expect(JSON.stringify(prompt)).not.toContain(token);
  expect(await first).toMatchObject({ ok: false });
  const changed = structuredClone(request), second = access.call("chat", token, changed);
  changed.args.operation = "update";
  await Promise.resolve();
  expect(state.executed).toBe(0);
  const next = respond(true);
  expect(next.id).not.toBe(prompt.id);
  expect(JSON.parse(next.details!.content)).toEqual(request);
  expect(await second).toEqual({ ok: true, value: stats });
  expect(state.executed).toBe(1); expect(interactions.snapshot()).toEqual([]);
});

it.each(["close", "disconnect", "expiry", "role", "source"])("%s invalidates the pending approval", async reason => {
  const { access, token, interactions, state, respond } = fixture();
  const controller = new AbortController();
  const result = access.call("chat", token, request, controller.signal);
  await Promise.resolve();
  expect(interactions.snapshot()).toHaveLength(1);
  if (reason === "close") access.close("chat", token);
  else if (reason === "disconnect") controller.abort();
  else {
    if (reason === "expiry") state.now += 3_600_000;
    if (reason === "role") state.actor = "other";
    if (reason === "source") state.fingerprint = "other";
    respond(true);
  }
  expect(await result).toMatchObject({ ok: false });
  expect(interactions.snapshot()).toEqual([]); expect(state.executed).toBe(0);
});

it("bounds scheduled returns, omits reminders, and withholds a result after revocation", async () => {
  const { access, token, state, respond } = fixture(["schedule"]);
  const list = async () => {
    const result = access.call("chat", token, { name: "schedule", args: { kind: "list" } });
    await Promise.resolve(); respond(true); return result;
  };
  expect(await list()).toEqual({ ok: true, value: { scheduled: [{ dueAt: 123 }] } });
  state.waits = 129;
  expect(await list()).toMatchObject({ ok: false });
  state.waits = 1; state.revoked = true;
  expect(await list()).toMatchObject({ ok: false });
});
