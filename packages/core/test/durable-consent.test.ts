import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appInteractionSchema } from "@promi/protocol";
import { PromiRuntime, type PermissionPolicy } from "@promi/runtime";
import { openPromiRuntime } from "@promi/runtime/node";
import { context, defineTask, GenerationTask, MemoryStorage, ToolTask, type TaskId } from "@promi/runtime/native";
import { createModels, defineExtension, defineTool, fauxAssistantMessage, fauxProvider, fauxToolCall, obj } from "@promi/runtime/testing";
import { expect, it, vi } from "vitest";
import { DurableConsentBridge } from "../src/core/security/durable-consent.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";

function setup(steps: "call" | "resume", policy: PermissionPolicy = () => ({ kind: "ask", revision: "v1", summary: "Perform the test effect", ttlMs: 60000 })) {
  let effects = 0;
  const faux = fauxProvider({ tokensPerSecond: Infinity });
  faux.setResponses([...(steps === "call" ? [fauxAssistantMessage(fauxToolCall("effect", {}), { stopReason: "toolUse" })] : []), fauxAssistantMessage("Settled")]);
  const models = createModels(); models.setProvider(faux.provider);
  return {
    options: { models, policy, extensions: [defineExtension({ name: "test.effect", tools: [defineTool({
      name: "effect", description: "Test effect", replay: "unsafe", parameters: obj({}),
      async execute() { effects++; return { output: [{ type: "text", text: "Done" }] }; },
    })] })] },
    effects: () => effects,
  };
}

/** This fixture admits only actual model-run-owned native tool tasks. Production also
 * follows owning conversation edges and denies until/host capabilities before judging. */
async function modelRun(runtime: PromiRuntime, id: TaskId) {
  let task = await runtime.engine.getTask(id, context.BACKGROUND_CONTEXT);
  if (task?.kind !== ToolTask.definition.name) return false;
  for (let depth = 0; depth < 64; depth++) {
    if (!task) return false;
    if (task.owner === undefined) return task.kind === GenerationTask.definition.name;
    task = await runtime.engine.getTask(task.owner, context.BACKGROUND_CONTEXT);
  }
  return false;
}
function bridge(runtime: PromiRuntime, interactions: InteractionBroker, diagnostics: string[]) {
  return new DurableConsentBridge({ runtime, interactions,
    authorizeInteraction: (id) => modelRun(runtime, id), diagnostic: (message) => diagnostics.push(message),
  });
}
async function dialog(interactions: InteractionBroker) {
  await expect.poll(() => interactions.snapshot().length).toBe(1);
  return appInteractionSchema.parse(interactions.snapshot()[0]);
}

it.each([true, false])("restores a native pending receipt into the existing renderer interaction contract and records decision %s", async (confirmed) => {
  const directory = await mkdtemp(join(tmpdir(), "promi-native-consent-"));
  const paths = { databaseFile: join(directory, "runtime.sqlite"), lockDirectory: join(directory, "runtime.lock") };
  const firstFixture = setup("call"), first = await openPromiRuntime(paths, firstFixture.options);
  const firstInteractions = new InteractionBroker(), diagnostics: string[] = [];
  const firstBridge = bridge(first.runtime, firstInteractions, diagnostics);
  try {
    await first.runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
    const submission = await first.runtime.submit("owner", { type: "input", content: "Use the tool", requestId: "request" });
    const original = await dialog(firstInteractions);
    expect(original).toMatchObject({ kind: "confirm", sessionId: "owner", confirmLabel: "Allow once" });
    expect(firstFixture.effects()).toBe(0);
    const id = (await first.runtime.pendingPermissions("owner"))[0]!.id;
    firstBridge.close(); expect(firstInteractions.snapshot()).toEqual([]);
    await first.close();
    const secondFixture = setup("resume"), second = await openPromiRuntime(paths, secondFixture.options);
    const secondInteractions = new InteractionBroker(), secondBridge = bridge(second.runtime, secondInteractions, diagnostics);
    try {
      second.runtime.resume();
      const restored = await dialog(secondInteractions);
      expect(restored.id).not.toBe(original.id);
      expect((await second.runtime.pendingPermissions("owner"))[0]?.id).toBe(id);
      secondInteractions.respond({ kind: "confirm", interactionId: restored.id, confirmed });
      await (await second.runtime.engine.submission(submission.id, context.BACKGROUND_CONTEXT))!.wait(context.BACKGROUND_CONTEXT);
      expect(secondFixture.effects()).toBe(confirmed ? 1 : 0);
      expect((await second.runtime.pendingPermissions("owner"))[0]?.status).toBe(confirmed ? "allow" : "deny");
      await expect.poll(() => secondInteractions.snapshot()).toEqual([]);
      expect(diagnostics).toEqual([]);
    } finally { secondBridge.close(); await second.close(); }
  } finally { firstBridge.close(); await first.close(); await rm(directory, { recursive: true, force: true }); }
});

it("routes genuine child ownership to its parent dialog while refusing another public chat", async () => {
  const fixture = setup("call"), runtime = await PromiRuntime.open(new MemoryStorage(), fixture.options);
  const interactions = new InteractionBroker(), diagnostics: string[] = [], consent = bridge(runtime, interactions, diagnostics);
  try {
    const parent = await runtime.create("owner"), other = await runtime.create("other");
    const Anchor = defineTask<null, { phase: "sleep" }, null>({ name: "test.owner", version: 1, initial: () => ({ phase: "sleep" }),
      phases: { sleep: (_t, r, ctx) => r.sleepUntil(r.now() + 86400000, { phase: "sleep" }, ctx) },
      abort: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
    });
    runtime.install(defineExtension({ name: "test.owner", tasks: [Anchor] }));
    const anchor = await runtime.engine.commit((tx) => tx.createTask(Anchor, null,
      { conversationId: parent.id, ownership: { kind: "conversation" }, background: true }), context.BACKGROUND_CONTEXT);
    const child = await runtime.engine.createConversation({ ownership: { kind: "task", taskId: anchor }, agent: { model: { provider: "faux", modelId: "faux-1" } } }, context.BACKGROUND_CONTEXT);
    const submission = await child.submit({ type: "input", content: "Use the tool", requestId: "child-request" }, context.BACKGROUND_CONTEXT);
    const request = await dialog(interactions);
    expect(request).toMatchObject({ sessionId: "owner", title: "Allow this delegated task?" });
    const { Permissions } = await import("@promi/runtime");
    const receipt = (await runtime.engine.snapshot(Permissions, child.id, context.BACKGROUND_CONTEXT))!.items[0]!;
    await expect(runtime.decideOwned("other", child.id, receipt.id, "allow")).rejects.toThrow("outside this chat");
    expect(other.id).not.toBe(parent.id); expect(fixture.effects()).toBe(0);
    interactions.respond({ kind: "confirm", interactionId: request.id, confirmed: true });
    await submission.wait(context.BACKGROUND_CONTEXT);
    expect(fixture.effects()).toBe(1); expect(diagnostics).toEqual([]);
  } finally { consent.close(); await runtime.close(); }
});

it("Stop retracts the old dialog and a stale policy cannot authorize effects", async () => {
  let revision = "v1";
  const fixture = setup("call", () => ({ kind: "ask", revision, summary: "Test effect", ttlMs: 60000 }));
  const runtime = await PromiRuntime.open(new MemoryStorage(), fixture.options);
  const interactions = new InteractionBroker(), diagnostics: string[] = [], consent = bridge(runtime, interactions, diagnostics);
  try {
    await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
    const submitted = await runtime.submit("owner", { type: "input", content: "Use the tool", requestId: "request" });
    const request = await dialog(interactions);
    revision = "v2";
    interactions.respond({ kind: "confirm", interactionId: request.id, confirmed: true });
    await submitted.wait(context.BACKGROUND_CONTEXT);
    expect(fixture.effects()).toBe(0);
    expect(diagnostics).toEqual([]);
  } finally { consent.close(); await runtime.close(); }
  const next = setup("call"), second = await PromiRuntime.open(new MemoryStorage(), next.options);
  const pending = new InteractionBroker(), secondBridge = bridge(second, pending, []);
  try {
    await second.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
    await second.submit("owner", { type: "input", content: "Use the tool", requestId: "request" });
    const request = await dialog(pending);
    await second.stop("owner");
    await expect.poll(() => pending.snapshot()).toEqual([]);
    expect(() => pending.respond({ kind: "confirm", interactionId: request.id, confirmed: true })).toThrow("no longer waiting");
    expect(next.effects()).toBe(0);
  } finally { secondBridge.close(); await second.close(); }
});

it("expires an unanswered permission without running the tool", async () => {
  const fixture = setup("call", () => ({ kind: "ask", revision: "v1", summary: "Test effect", ttlMs: 200 }));
  const runtime = await PromiRuntime.open(new MemoryStorage(), fixture.options);
  const interactions = new InteractionBroker(), consent = bridge(runtime, interactions, []);
  try {
    const chat = await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
    const submitted = await runtime.submit("owner", { type: "input", content: "Use the tool", requestId: "request" });
    await submitted.wait(context.withAbortSignal(AbortSignal.timeout(3000), context.BACKGROUND_CONTEXT));
    expect(fixture.effects()).toBe(0);
    expect((await runtime.pendingPermissions("owner"))[0]?.status).toBe("expired");
    await expect.poll(() => interactions.snapshot()).toEqual([]);
    const entries = await chat.entries({ order: "ascending" }, 20, undefined, context.BACKGROUND_CONTEXT);
    expect(JSON.stringify(entries.items.flatMap(entry => entry.model ?? []))).toContain("The approval request expired. The tool did not run.");
  } finally { consent.close(); await runtime.close(); }
});

it("reconciles an already-pending receipt after transient read and dialog-open failures without another commit", async () => {
  const fixture = setup("call"), runtime = await PromiRuntime.open(new MemoryStorage(), fixture.options);
  const interactions = new InteractionBroker();
  try {
    await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
    const submitted = await runtime.submit("owner", { type: "input", content: "Use the tool", requestId: "request" });
    await expect.poll(async () => (await runtime.pendingPermissions("owner"))[0]?.status).toBe("pending");
    const read = vi.spyOn(runtime.engine, "inspect").mockRejectedValueOnce(new Error("temporary read failure"));
    const open = vi.spyOn(interactions, "request").mockRejectedValueOnce(new Error("temporary publication failure"));
    const consent = bridge(runtime, interactions, []);
    try {
      const request = await dialog(interactions);
      expect(read.mock.calls.length).toBeGreaterThan(1);
      expect(open).toHaveBeenCalledTimes(2);
      interactions.respond({ kind: "confirm", interactionId: request.id, confirmed: true });
      await submitted.wait(context.withAbortSignal(AbortSignal.timeout(3_000), context.BACKGROUND_CONTEXT));
      expect(fixture.effects()).toBe(1);
      consent.refresh();
      await consent.flush();
      expect(open).toHaveBeenCalledTimes(2);
      expect(interactions.snapshot()).toEqual([]);
    } finally { consent.close(); }
  } finally { await runtime.close(); }
});

it.each([true, false])("does not replay a human answer when its decision write fails (committed: %s)", async (committed) => {
  const fixture = setup("call"), runtime = await PromiRuntime.open(new MemoryStorage(), fixture.options);
  const interactions = new InteractionBroker(), consent = bridge(runtime, interactions, []);
  const decide = runtime.decideOwned.bind(runtime);
  const write = vi.spyOn(runtime, "decideOwned").mockImplementationOnce(async (...args) => {
    if (committed) await decide(...args);
    throw new Error("temporary write failure");
  });
  try {
    await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
    const submitted = await runtime.submit("owner", { type: "input", content: "Use the tool", requestId: "request" });
    const request = await dialog(interactions);
    interactions.respond({ kind: "confirm", interactionId: request.id, confirmed: true });
    await submitted.wait(context.withAbortSignal(AbortSignal.timeout(3_000), context.BACKGROUND_CONTEXT));
    expect(write.mock.calls.map(args => args[3])).toEqual(committed ? ["allow"] : ["allow", "cancelled"]);
    expect((await runtime.pendingPermissions("owner"))[0]?.status).toBe(committed ? "allow" : "cancelled");
    expect(fixture.effects()).toBe(committed ? 1 : 0);
    expect(interactions.snapshot()).toEqual([]);
  } finally { consent.close(); await runtime.close(); }
});
