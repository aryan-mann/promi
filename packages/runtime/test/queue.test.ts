import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { defineDocFamily, defineExtension, defineTool, InboxDoc, type SubmissionId } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { openPromiRuntime } from "../src/node";
import { queueItemId, queuedText } from "../src/queue";

function setup(steps: FauxResponseStep[]) {
  const started = Promise.withResolvers<void>();
  const faux = fauxProvider({ tokensPerSecond: Infinity, models: [{ id: "faux-1", input: ["text", "image"] }] });
  faux.setResponses(steps);
  const models = createModels(); models.setProvider(faux.provider);
  const tools = defineExtension({ name: "test.wait", tools: [defineTool({
    name: "hold", description: "Harmless cancellable fixture", replay: "safe", parameters: obj({}),
    async execute(_args, _api, ctx) {
      started.resolve();
      await new Promise<void>((_resolve, reject) => {
        ctx.abortSignal?.throwIfAborted();
        ctx.abortSignal?.addEventListener("abort", () => reject(new Error("Cancelled")), { once: true });
      });
      return {};
    },
  })] });
  return { started: started.promise, options: { models, extensions: [tools], policy: () => ({ kind: "allow" as const, revision: "fixture" }) } };
}
const initial = () => fauxAssistantMessage(fauxToolCall("hold", {}), { stopReason: "toolUse" });
const agent = { model: { provider: "faux", modelId: "faux-1" } };

it("force-sends selected native inbox items once, preserves attachments/order and retains other queued intent", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-native-queue-"));
  const received: string[] = [];
  const fixture = setup([initial(), (input) => { received.push(JSON.stringify(input.messages)); return fauxAssistantMessage("Combined answer"); }, (input) => { received.push(JSON.stringify(input.messages)); return fauxAssistantMessage("Other answer"); }]);
  const opened = await openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "core.lock") }, fixture.options);
  try {
    const chat = await opened.runtime.create("chat", agent);
    const active = await opened.runtime.submit("chat", { type: "input", content: "Initial request", requestId: "initial" });
    await fixture.started;
    const image = { type: "image" as const, mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jibkAAAAASUVORK5CYII=" };
    const first = await opened.runtime.submit("chat", { type: "input", content: [{ type: "text", text: "First" }, image], requestId: "one",
      entry: { kind: "promi.user-clock", data: { messageTimezone: "Europe/London" } } });
    const second = await opened.runtime.submit("chat", { type: "input", content: [{ type: "text", text: "Second" }, image], requestId: "two" });
    const other = await opened.runtime.submit("chat", { type: "input", content: "Other queued intent", requestId: "other" });
    const id = queueItemId(chat.id, first.id);
    await opened.runtime.editQueued("chat", id, "Edited first", "First");
    await expect(opened.runtime.editQueued("chat", id, "Stale edit", "First")).rejects.toThrow("changed in another view");
    const selected = [queueItemId(chat.id, second.id), id]; // selection order cannot reorder the actual queue
    const [forced, retry] = await Promise.all([opened.runtime.sendQueued("chat", selected), opened.runtime.sendQueued("chat", selected)]);
    expect(retry).toBe(forced);
    // Independently pin the historical standalone address, key and ordered native IDs.
    const v1 = defineDocFamily<{ submission?: SubmissionId; selected: SubmissionId[] }, null>({
      family: true, kind: "promi.force-queue", version: 1, scope: "conversation", history: "latest", fork: "initial",
      initial: () => ({ selected: [] }), checkpointWhen: () => true,
    });
    const key = createHash("sha256").update(JSON.stringify([...selected].sort())).digest("hex");
    expect(await opened.runtime.engine.snapshot(v1, chat.id, key, context)).toEqual({ submission: forced, selected: [first.id, second.id] });
    expect((await (await opened.runtime.engine.submission(forced, context))!.wait(context)).status).toBe("done");
    await chat.waitForIdle(context);
    expect((await active.wait(context)).status).toBe("unanswered");
    expect((await first.wait(context)).status).toBe("done");
    expect((await second.wait(context)).status).toBe("unanswered");
    expect((await other.wait(context)).status).toBe("done");
    const history = (await opened.runtime.history("chat")).items;
    expect(history.find(entry => entry.kind === "promi.user-clock")?.data).toEqual({ messageTimezone: "Europe/London" });
    const users = history.flatMap((entry) => entry.model ?? []).filter((message) => message.role === "user");
    expect(users).toHaveLength(3);
    expect(users[1]?.content).toEqual([{ type: "text", text: "Edited first" }, image, { type: "text", text: "Second" }, image]);
    expect(users[2]?.content).toBe("Other queued intent");
    expect(received).toHaveLength(2);
    await expect(opened.runtime.editQueued("chat", id, "Too late", "Edited first")).rejects.toThrow("no longer editable");
  } finally { await opened.close(); await rm(root, { recursive: true, force: true }); }
});

it("Stop preserves an edited draft across reopen without retrying its original content or active work", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-native-queue-reopen-"));
  const paths = { databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "core.lock") };
  const fixture = setup([initial()]);
  const first = await openPromiRuntime(paths, fixture.options);
  try {
    const chat = await first.runtime.create("chat", agent);
    await first.runtime.submit("chat", { type: "input", content: "Active request", requestId: "active" });
    await fixture.started;
    const queued = await first.runtime.submit("chat", { type: "input", content: "Original", requestId: "queued" });
    const id = queueItemId(chat.id, queued.id);
    await first.runtime.editQueued("chat", id, "Edited", "Original");
    await first.runtime.stop("chat");
    expect((await queued.status(context)).status).toBe("queued");
    await first.close();
    const next = setup([fauxAssistantMessage("Recovered queued answer"), fauxAssistantMessage("New intent answered")]);
    const reopened = await openPromiRuntime(paths, next.options);
    try {
      const recovered = await reopened.runtime.conversation("chat");
      const inbox = await reopened.runtime.engine.snapshot(InboxDoc, recovered.id, context);
      const item = inbox?.items[0];
      expect(item?.id).toBe(queued.id);
      expect(item?.mode !== "write" && item !== undefined ? queuedText(item.content) : undefined).toBe("Edited");
      const retried = await reopened.runtime.submit("chat", { type: "input", content: "Original", requestId: "queued" });
      expect(retried.id).toBe(queued.id);
      expect((await reopened.runtime.engine.snapshot(InboxDoc, recovered.id, context))?.items[0]).toEqual(item);
      await reopened.runtime.submit("chat", { type: "input", content: "Explicit new intent", requestId: "new" });
      await recovered.waitForIdle(context);
      const users = (await reopened.runtime.history("chat")).items.flatMap((entry) => entry.model ?? []).filter((message) => message.role === "user");
      expect(users.map((message) => message.content)).toEqual(["Active request", "Edited", "Explicit new intent"]);
    } finally { await reopened.close(); }
  } finally { await first.close(); await rm(root, { recursive: true, force: true }); }
});
