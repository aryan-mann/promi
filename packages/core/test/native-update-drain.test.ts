import { PromiRuntime, createNativeFoundation } from "@promi/runtime";
import { sessionHistoryItemSchema } from "@promi/protocol";
import { expect, it } from "vitest";
import { context, createRegistry, defineExtension, defineTool, Harness, InboxDoc, MemoryStorage, schema } from "@promi/runtime/native";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@promi/runtime/testing";
import { createUpdateDrain } from "../src/core/lifecycle/update-drain.js";
import { attributedInput } from "../src/core/system/product-tools/notifications.js";

it("warns only on a model request, without writing a user message or retaining a cancelled warning", async () => {
  const drain = createUpdateDrain(), registry = createRegistry(), ctx = context.BACKGROUND_CONTEXT;
  registry.install(drain.extension);
  const models = createModels(), faux = fauxProvider({ tokensPerSecond: Infinity });
  models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { registry, models }, ctx);
  try {
    const chat = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [drain.extension] } });
    const warned: boolean[] = [];
    const send = async (content: string) => {
      faux.setResponses([({ messages }) => {
        warned.push(messages.some(m => m.role === "system" && String(m.content).includes("Promi is about to update")));
        return fauxAssistantMessage("Done");
      }]);
      await (await chat.submit({ type: "input", content }, ctx)).wait(ctx);
      await chat.waitForIdle(ctx);
    };
    drain.warn();
    await send("Original input");
    drain.clear();
    await send("Next input");
    expect(warned).toEqual([true, false]);
    expect((await chat.context(ctx)).messages.filter(m => m.role === "user").map(m => m.content)).toEqual(["Original input", "Next input"]);
    expect(JSON.stringify((await chat.context(ctx)).messages)).not.toContain("Promi is about to update");
  } finally { await harness.close(ctx); }
});


it("durably aborts a reply blocked on a tool without a grace warning and marks only its chat", async () => {
  const drain = createUpdateDrain(), bg = context.BACKGROUND_CONTEXT;
  const bounded = context.withAbortSignal(AbortSignal.timeout(4_000), bg);
  const models = createModels(), faux = fauxProvider({ tokensPerSecond: Infinity });
  models.setProvider(faux.provider);
  const foundation = createNativeFoundation({ role: "Drain test" });
  let enterTool!: () => void, releaseTool!: () => void;
  const entered = new Promise<void>(resolve => { enterTool = resolve; });
  const released = new Promise<void>(resolve => { releaseTool = resolve; });
  const hold = defineTool({ name: "hold_fixture", description: "Hold a test reply", parameters: schema.obj({}),
    async execute() { enterTool(); await released; return { output: [{ type: "text", text: "Released" }] }; } });
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models, policy: async () => ({ kind: "allow", revision: "fixture" }),
    extensions: [...foundation.extensions, defineExtension({ name: "test.hold", tools: [hold] }), drain.extension] });
  try {
    const model = { provider: "faux", modelId: "faux-1" };
    const active = await runtime.create("active", { model });
    await runtime.create("idle", { model });
    runtime.resume();
    faux.setResponses([fauxAssistantMessage(fauxToolCall(hold.name, {}), { stopReason: "toolUse" })]);
    const input = await active.submit({ type: "input", content: "Hold the reply" }, bounded);
    await Promise.race([entered, input.wait(bounded).then(() => { throw new Error("Reply ended before tool entered"); })]);
    await active.submit({ type: "input", content: "Keep this queued", whenBusy: "followUp" }, bounded);
    const marked: string[] = [];
    await drain.interrupt(runtime, "update-id", async id => { marked.push(id); });
    expect(marked).toEqual(["active"]);
    releaseTool();
    expect(await input.wait(bounded)).toMatchObject({ status: "unanswered", reason: "aborted" });
    await active.waitForIdle(bounded);
    expect((await runtime.engine.snapshot(InboxDoc, active.id, bg))?.items).toMatchObject([{ content: "Keep this queued" }]);
  } finally { releaseTool(); await runtime.close(); await foundation.close(); }
});

it("waits for a responsive aborted reply to settle so the update notice appends directly instead of queueing", async () => {
  const drain = createUpdateDrain(), bg = context.BACKGROUND_CONTEXT;
  const bounded = context.withAbortSignal(AbortSignal.timeout(4_000), bg);
  const models = createModels(), faux = fauxProvider({ tokensPerSecond: Infinity });
  models.setProvider(faux.provider);
  const foundation = createNativeFoundation({ role: "Drain responsive test" });
  let enterTool!: () => void;
  const entered = new Promise<void>(resolve => { enterTool = resolve; });
  const abortable = defineTool({
    name: "abortable_fixture", description: "Abortable tool", parameters: schema.obj({}),
    async execute(_input, _api, ctx) {
      enterTool();
      await new Promise<void>(resolve => { ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true }); });
      return { output: [{ type: "text", text: "Aborted" }] };
    },
  });
  const runtime = await PromiRuntime.open(new MemoryStorage(), {
    models, policy: async () => ({ kind: "allow", revision: "fixture" }),
    extensions: [...foundation.extensions, defineExtension({ name: "test.abortable", tools: [abortable] }), drain.extension],
  });
  try {
    const active = await runtime.create("active", { model: { provider: "faux", modelId: "faux-1" } });
    runtime.resume();
    faux.setResponses([fauxAssistantMessage(fauxToolCall(abortable.name, {}), { stopReason: "toolUse" })]);
    const input = await active.submit({ type: "input", content: "Start work" }, bounded);
    await Promise.race([entered, input.wait(bounded).then(() => { throw new Error("Reply ended before tool entered"); })]);
    drain.warn();
    let noticeStatus: string | undefined;
    let emittedNoticeId: string | undefined;
    await drain.interrupt(runtime, "f5945e07-52d5-4521-8a01-cf5f04ca0f3a", async (_id, noticeId) => {
      emittedNoticeId = noticeId;
      const sub = await active.submit({
        type: "write",
        requestId: `promi:host-note:${noticeId}`,
        entry: { kind: "promi.notification", data: { source: { chatId: "active", title: "Promi" }, title: "Interrupted by an update", priority: "normal", content: "Review what finished before continuing.", urgent: false, notificationId: noticeId }, model: [{ role: "user", content: "Interrupted by an update", timestamp: Date.now() }] },
      }, bounded);
      noticeStatus = (await sub.status(bounded)).status;
    });
    expect(emittedNoticeId).toMatch(/^[a-f0-9]{64}$/);
    expect(noticeStatus).toBe("done");
    expect((await runtime.engine.snapshot(InboxDoc, active.id, bg))?.items).toEqual([]);

    // Both the new hashed noticeId and an already-persisted legacy "<jobId>:<chatId>" notificationId
    // project into a valid SessionHistoryItem without breaking trajectory/security validation.
    for (const notificationId of [emittedNoticeId!, "f5945e07-52d5-4521-8a01-cf5f04ca0f3a:c2b4aff3-f5f6-46d6-bf47-ff24f9529bb7"]) {
      const projected = attributedInput({
        kind: "promi.notification",
        data: { source: { chatId: "c2b4aff3-f5f6-46d6-bf47-ff24f9529bb7", title: "Promi" }, title: "Interrupted by an update", priority: "normal", content: "Review what finished.", summary: "Review what finished.", urgent: false, notificationId },
      }, "c2b4aff3-f5f6-46d6-bf47-ff24f9529bb7", "M&M small stuff");
      expect(() => sessionHistoryItemSchema.parse({ id: "d-667133-0", timestamp: 1, role: "notification", ...Object(projected) })).not.toThrow();
    }
  } finally { await runtime.close(); await foundation.close(); }
});
