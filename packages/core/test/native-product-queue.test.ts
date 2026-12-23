import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queueItemId } from "@promi/runtime";
import { context, defineDocFamily, InboxDoc, LiveDoc, type SubmissionId, type Tx, type UserInput } from "@promi/runtime/native";
import { openPromiRuntime } from "@promi/runtime/node";
import { createModels, defineExtension, defineTool, fauxAssistantMessage, fauxProvider, fauxToolCall, obj } from "@promi/runtime/testing";
import { afterEach, expect, it } from "vitest";
import { productQueue } from "../src/core/chats/queue.js";
import { admitProduct, bg, ProductChat, rowIdentity } from "../src/core/system/product-tools/state.js";

// Exercise the actual product adapter, native SQLite commits, cancellation and placement.
const row = { id: "queue-test", kind: "chat", createdAt: 1 };
const identity = rowIdentity(row);
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "promi-product-queue-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const paths = { databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") };
  let signalStart!: () => void;
  const started = new Promise<void>(resolve => { signalStart = resolve; });
  const hold = defineTool({
    name: "hold", description: "Wait for cancellation", replay: "safe", parameters: obj({}),
    async execute(_args, _api, ctx) {
      signalStart();
      await context.awaitWithContext(new Promise<void>(() => {}), ctx);
      return {};
    },
  });
  const provider = fauxProvider({ tokensPerSecond: Infinity, models: [{ id: "faux-1", input: ["text", "image"] }] });
  provider.setResponses([
    fauxAssistantMessage(fauxToolCall("hold", {}), { stopReason: "toolUse" }),
    fauxAssistantMessage("Combined"), fauxAssistantMessage("Other"), fauxAssistantMessage("Protected"),
  ]);
  const models = createModels(); models.setProvider(provider.provider);
  const open = async () => {
    const opened = await openPromiRuntime(paths, {
      models, extensions: [defineExtension({ name: "queue.test", tools: [hold] })],
      policy: () => ({ kind: "allow", revision: "fixture" }),
    });
    cleanup.push(() => opened.close());
    return opened;
  };
  const { runtime, close } = await open();
  const chat = await runtime.create(row.id, { model: { provider: "faux", modelId: "faux-1" } });
  await chat.commit(async tx => {
    const state = await tx.doc(ProductChat, chat.id);
    state.phase = "ready"; state.publicId = row.id; state.rowIdentity = identity;
  }, bg);
  const queue = (authorize: (tx: Tx) => void | Promise<void> = () => {}) => productQueue(runtime.engine, chat, row.id, identity, authorize);
  async function submit(requestId: string, content: UserInput, entry?: { kind: string; data: Record<string, string> }) {
    const { submission } = await admitProduct(runtime, chat, row.id, identity, { type: "input", requestId, content, ...(entry && { entry }) });
    return { submission, id: queueItemId(chat.id, submission.id) };
  }
  const active = await submit("active", "First turn");
  await started;
  return { runtime, chat, active, queue, submit, close, open };
}

const receiptKey = (ids: string[]) => createHash("sha256").update(JSON.stringify([...ids].sort())).digest("hex");
const historicalProductReceipt = defineDocFamily<{ submission?: SubmissionId }, null>({
  family: true, kind: "promi.product-force", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({}), checkpointWhen: () => true,
});

it("edits and reorders via product policy, combines in inbox order and honors a v1 receipt after reopen", async () => {
  const f = await fixture(), queue = f.queue();
  const a = { type: "image" as const, mimeType: "image/png", data: "YQ==" };
  const b = { ...a, data: "Yg==" };
  const first = await f.submit("first", [{ type: "text", text: "First" }, a]);
  const second = await f.submit("second", [{ type: "text", text: "Second" }, b],
    { kind: "promi.user-clock", data: { messageTimezone: "Europe/London" } });
  const other = await f.submit("other", "Leave me");
  const removed = await f.submit("remove", "Remove me");
  await queue.remove(removed.id);
  expect(await removed.submission.status(bg)).toMatchObject({ status: "unanswered", reason: "aborted" });
  await expect(queue.remove(removed.id)).rejects.toThrow("no longer exists");
  await expect(queue.reorder([first.id, second.id])).rejects.toThrow("changed");
  await queue.reorder([second.id, other.id, first.id]);
  await queue.edit(first.id, "Edited", "First");
  await expect(queue.edit(first.id, "Stale", "First")).rejects.toThrow("changed");
  const protectedItem = await f.submit("protected", "Form answer", { kind: "promi.message-ui-answer", data: { answerId: "one" } });
  await expect(queue.send([protectedItem.id])).rejects.toThrow("selection changed");
  await expect(queue.remove(protectedItem.id)).rejects.toThrow();
  await expect(queue.edit(protectedItem.id, "Replace", "Form answer")).rejects.toThrow();
  expect((await f.active.submission.status(bg)).status).toBe("placed");

  const ids = [first.id, second.id];
  const sent = await queue.send(ids);
  await f.chat.waitForIdle(bg);
  expect(await first.submission.status(bg)).toMatchObject({ status: "unanswered", reason: "combined", detail: { into: second.submission.id } });
  expect((await second.submission.status(bg)).status).toBe("done");
  const entries = (await f.runtime.history(row.id)).items;
  expect(entries.find(e => e.kind === "promi.user-clock")?.data).toEqual({ messageTimezone: "Europe/London" });
  expect(entries.flatMap(e => e.model ?? []).filter(m => m.role === "user").map(m => m.content)).toEqual([
    "First turn", [{ type: "text", text: "Second" }, b, { type: "text", text: "Edited" }, a], "Leave me", "Form answer",
  ]);
  await f.close();
  const { runtime } = await f.open();
  const chat = await runtime.conversation(row.id);
  expect(await runtime.engine.snapshot(historicalProductReceipt, chat.id, receiptKey(ids), bg)).toEqual({ submission: sent });
  const denied = productQueue(runtime.engine, chat, row.id, identity, () => { throw new Error("revoked"); });
  await expect(denied.send(ids)).rejects.toThrow("revoked");
  expect(await productQueue(runtime.engine, chat, row.id, identity, () => {}).send([...ids].reverse())).toBe(sent);
  expect((await runtime.history(row.id)).items).toEqual(entries);
});

it("rechecks authorization without repeating admission effects after SQLite reopen", async () => {
  const f = await fixture();
  const draft = { type: "input" as const, requestId: "one-shot", content: "Once" };
  let effects = 0;
  const acknowledge = async () => { effects++; };
  const first = await admitProduct(f.runtime, f.chat, row.id, identity, draft, undefined, acknowledge);
  await f.runtime.stop(row.id);
  await f.close();
  const { runtime } = await f.open();
  const chat = await runtime.conversation(row.id);
  const revoked = () => { throw new Error("revoked"); };
  await expect(admitProduct(runtime, chat, row.id, identity, draft, revoked, acknowledge)).rejects.toThrow("revoked");
  await expect(admitProduct(runtime, chat, row.id, identity, draft, undefined, acknowledge, revoked)).rejects.toThrow("revoked");
  const retry = await admitProduct(runtime, chat, row.id, identity, draft, undefined, acknowledge);
  expect(retry.submission.id).toBe(first.submission.id);
  expect(retry.admitted).toBe(false);
  expect(effects).toBe(1);
});

it("refuses invalid selections before cancellation and repeats product authorization at final admission", async () => {
  const f = await fixture(), queue = f.queue();
  const { id, submission } = await f.submit("draft", "Original");
  for (const text of [" ", "/reset", "a".repeat(60_001)]) await expect(queue.edit(id, text, "Original")).rejects.toThrow("ordinary");
  for (const ids of [[], [id, id], [id, "missing"], Array.from({ length: 1_001 }, (_, i) => String(i))]) {
    await expect(queue.send(ids)).rejects.toThrow("selection");
  }
  expect((await f.active.submission.status(bg)).status).toBe("placed");
  const revoked = f.queue(async tx => {
    if (!(await tx.doc(LiveDoc, f.chat.id)).run) throw new Error("model permission changed");
  });
  await expect(revoked.send([id])).rejects.toThrow("permission changed");
  expect((await f.active.submission.status(bg)).status).toBe("unanswered");
  expect((await submission.status(bg)).status).toBe("queued");
  expect((await f.runtime.engine.snapshot(InboxDoc, f.chat.id, bg))?.items).toMatchObject([{ content: "Original" }]);
  await queue.send([id]);
  expect((await submission.wait(bg)).status).toBe("done");
});

it("never settles or retries drafts against an existing Pi request without a force receipt", async () => {
  const f = await fixture();
  const { id, submission } = await f.submit("draft", "Keep me");
  await f.chat.submit({ type: "write", requestId: `promi:force:${receiptKey([id])}`, entry: { kind: "fixture.note" } }, bg);
  await expect(f.queue().send([id])).rejects.toThrow("uncertain");
  expect((await f.active.submission.status(bg)).status).toBe("placed");
  expect((await submission.status(bg)).status).toBe("queued");
});

it("re-reads and bounds the final transaction's content, rolling back a refused combination", async () => {
  const f = await fixture();
  const { id, submission } = await f.submit("draft", "Original");
  // Inject a changed draft only into the post-cancellation transaction. Escaping the
  // NULs takes the serialized block over 32 Mi characters without writing a large DB.
  const changed = f.queue(async tx => {
    if ((await tx.doc(LiveDoc, f.chat.id)).run) return;
    const draft = (await tx.doc(InboxDoc, f.chat.id)).items[0];
    if (!draft || draft.mode === "write") throw new Error("Missing test draft");
    draft.content = "\0".repeat(5_592_406);
  });
  await expect(changed.send([id])).rejects.toThrow("Combined message too large");
  expect((await submission.status(bg)).status).toBe("queued");
  expect((await f.runtime.engine.snapshot(InboxDoc, f.chat.id, bg))?.items).toMatchObject([{ content: "Original" }]);
  expect(await f.chat.commit(tx => tx.submissionByRequest(f.chat.id, `promi:force:${receiptKey([id])}`), bg)).toBeUndefined();
});
