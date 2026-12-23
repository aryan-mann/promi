// UNRUN. Native Harness/PromiRuntime SQLite + actual product store/Directory/fork gate
// + actual protocol DTO boundary. No provider, assistant, model inference, fake HostCheck,
// replacement scheduler, or collaborator-shaped object cast. NOT full HTTP/service evidence.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createModels } from "@promi/runtime/models";
import { ConversationDirectory, PromiRuntime, createSchedules, Schedules, ScheduleRoots, type Schedule } from "@promi/runtime";
import { context, defineExtension, defineTask, NestedCallDoc, ToolTask, AgentDoc, type JsonObject, type SetTimer, type TaskId } from "@promi/runtime/native";
import { openNodeSqliteStorage } from "@promi/runtime/node";
import { deferredWaitListResponseSchema } from "@promi/protocol";
import { SessionStore } from "../src/core/chats/session-store.js";
import { forkProduct, hash, ProductChat, ready, rowIdentity } from "../src/core/system/product-tools/state.js";
import { NativeScheduleView, nativeScheduleProduct } from "../src/core/scheduling/schedule-view.js";
import { createNativeWaitTools, interruptNativeWaits } from "../src/core/scheduling/wait-tools.js";
const bg = context.BACKGROUND_CONTEXT;
class Clock {
  time = 1700000000000;
  timers = new Set<{ at: number; call: () => void }>();
  now = () => this.time;
  setTimer: SetTimer = (call, delay) => { const timer = { at: this.time + delay, call }; this.timers.add(timer); return () => { this.timers.delete(timer); }; };
  advance(ms: number) { this.time += ms; for (const t of [...this.timers]) if (t.at <= this.time) { this.timers.delete(t); t.call(); } }
}
const Caller = defineTask<{ tool: string; args: JsonObject }, { phase: "start" } | { phase: "finish" }, string>({
  name: "test.native-wait-caller", version: 1, initial: () => ({ phase: "start" }),
  phases: {
    start: (t, r, ctx) => r.commit(async tx => {
      const receipt = await tx.doc(NestedCallDoc, t.id, "call", null);
      const child = await tx.createTask(ToolTask, { kind: "nested", parent: t.id, parentCallId: String(t.id), key: "call", progress: false,
        call: { type: "toolCall", id: `${t.id}/call`, name: t.input.tool, arguments: t.input.args } }, { ownership: { kind: "task", taskId: t.id } });
      receipt.taskId = child;
      return { status: "waiting", checkpoint: { phase: "finish" }, on: [child], policy: "allSettled" };
    }, ctx),
    finish: async (t, r, ctx) => {
      const result = (await r.snapshot(NestedCallDoc, t.id, "call", ctx))?.result;
      await r.commit(() => ({ status: "terminal", outcome: { status: "completed", result: JSON.stringify(result) } }), ctx);
    },
  },
  abort: (_t, r, ctx) => r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "promi-schedule-product-")), clock = new Clock();
  const store = SessionStore.load(join(root, "product.sqlite"));
  let admissions = true;
  const product = nativeScheduleProduct({ row: id => store.get(id), assertAdmission() { if (!admissions) throw new Error("Admission stopped"); },
    // Kernel-only policy: admit an input only if the actual selected native agent has NO
    // model, guaranteeing native no_model rather than any inference. Not a simulation of
    // the production service's model-availability guard; parent tests must cover that.
    async assertModel(tx, selected) { if ((await tx.doc(AgentDoc, selected)).model) throw new Error("This fixture forbids model inference"); } });
  async function open() {
    const schedules = createSchedules({ product });
    const runtime = await PromiRuntime.open(await openNodeSqliteStorage(join(root, "native.sqlite")), {
      extensions: [schedules.extension, defineExtension({ name: "test.native-caller", tasks: [Caller] })],
      models: createModels(), policy: () => ({ kind: "allow", revision: "test" }), now: clock.now, setTimer: clock.setTimer,
      settings: { compaction: { enabled: false }, retry: { maxRetries: 0 } },
    });
    runtime.bindLifecycle(schedules);
    const view = await NativeScheduleView.open(runtime.engine, schedules, id => store.get(id), () => { throw new Error("Projection failed"); });
    const waits = createNativeWaitTools({ schedules, view, async authorize(api, ctx) {
      const publicId = (await runtime.publicIdentity(api.conversationId))?.publicId;
      const row = publicId && store.get(publicId);
      if (!row) throw new Error("Unknown source");
      await api.commit(async tx => {
        const task = await tx.task(api.taskId);
        if (!task || task.conversationId !== api.conversationId || task.abortRequested) throw new Error("Invalid caller");
        await ready(tx, api.conversationId, row.id, rowIdentity(row));
      }, ctx);
      return { publicId: row.id, assertCurrent: () => { ctx.abortSignal?.throwIfAborted(); } };
    } });
    runtime.install(waits.extension);
    let closed = false;
    return { runtime, schedules, view, waits, async close() { if (closed) return; closed = true; await view.close(); await runtime.close(); } };
  }
  const active: Awaited<ReturnType<typeof open>>[] = [];
  const start = async () => { const f = await open(); active.push(f); return f; };
  async function chat(f: Awaited<ReturnType<typeof open>>, id: string) {
    const row = { id, sessionFile: "", kind: "chat" as const, title: id, createdAt: clock.now(), updatedAt: clock.now() };
    store.upsert(row); const c = await f.runtime.create(id);
    await c.commit(async tx => Object.assign(await tx.doc(ProductChat, c.id), { phase: "ready", publicId: id, rowIdentity: rowIdentity(row) }), bg);
    return { row, c };
  }
  return { root, clock, store, product, start, chat, drain() { admissions = false; }, async close() { for (const f of active) await f.close(); store.close(); await rm(root, { recursive: true, force: true }); } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function sleeping(f: Awaited<ReturnType<Fixture["start"]>>, id: TaskId) {
  await expect.poll(async () => (await f.runtime.engine.getTask(id, bg))?.state.status).toBe("sleeping");
}
const spec = (at: number): Schedule => ({ kind: "once", requestId: "immutable", title: "Review", reminder: "Return to review", at });

describe("native schedule product binding (UNRUN)", () => {
  it("retains Stop/reopen work and delivers ONCE to SAME public ID's new native branch; independent fork owns none", async () => {
    const f = await fixture(); try {
      const first = await f.start(), { row, c } = await f.chat(first, "chat");
      const request = spec(f.clock.now() + 10000), id = await first.schedules.schedule(c.id, request);
      await sleeping(first, id); await first.runtime.stop(row.id); await sleeping(first, id);
      const marker = await c.commit(tx => tx.appendEntry(c.id, { kind: "test.marker", data: {} }), bg);
      const replacement = await forkProduct(first.runtime, row.id, rowIdentity(row), { publicId: row.id, rowIdentity: rowIdentity(row), creation: hash({ rewind: marker.id }), at: marker.id, replace: true });
      expect(replacement.id).not.toBe(c.id);
      expect(await first.runtime.publicIdentity(c.id)).toBeUndefined(); // no ordinary alias grant
      const forkRow = { ...row, id: "independent" }; f.store.upsert(forkRow);
      const fork = await forkProduct(first.runtime, row.id, rowIdentity(row), { publicId: forkRow.id, rowIdentity: rowIdentity(forkRow), creation: hash({ fork: marker.id }), at: marker.id });
      await fork.commit(async tx => { (await tx.doc(ProductChat, fork.id)).phase = "ready"; }, bg);
      expect((await first.schedules.list(fork.id))).toEqual([]);
      await first.view.refresh();
      expect(first.view.summaries()).toEqual({ chat: { count: 1, nextDueAt: request.at } });
      expect(first.view.list(forkRow.id).waits).toEqual([]);
      await first.close();
      const second = await f.start(); await second.view.refresh();
      expect(deferredWaitListResponseSchema.parse(second.view.list(row.id)).waits[0]?.id).toBe(`deferred:${id}`);
      f.clock.advance(10000); second.runtime.resume();
      expect((await second.runtime.engine.waitForTask(id, bg)).state.outcome.status).toBe("completed");
      const selected = await second.runtime.conversation(row.id); await selected.waitForIdle(bg);
      expect((await selected.entries({}, 100, undefined, bg)).items.filter(e => e.kind === "promi.scheduled-return")).toHaveLength(1);
      expect((await (await second.runtime.engine.conversation(c.id, bg))!.entries({}, 100, undefined, bg)).items.some(e => e.kind === "promi.scheduled-return")).toBe(false);
      second.runtime.resume(); f.clock.advance(100000); await second.view.refresh();
      expect(second.view.list(row.id).waits).toEqual([]);
      expect((await selected.entries({}, 100, undefined, bg)).items.filter(e => e.kind === "promi.scheduled-return")).toHaveLength(1);
    } finally { await f.close(); }
  });

  it("cancel resolves archived root, rejects another chat, persists its fence, and delete cancels every root", async () => {
    const f = await fixture(); try {
      const first = await f.start(), { row, c } = await f.chat(first, "chat"), other = await f.chat(first, "other");
      const request = spec(f.clock.now() + 10000), id = await first.schedules.schedule(c.id, request); await sleeping(first, id);
      const replacement = await forkProduct(first.runtime, row.id, rowIdentity(row), { publicId: row.id, rowIdentity: rowIdentity(row), creation: hash({ rewind: 1 }), replace: true });
      expect(await first.view.cancel(other.row.id, `deferred:${id}`)).toEqual({ id: `deferred:${id}`, cancelled: false });
      expect(await first.view.cancel(row.id, `deferred:${id}`)).toEqual({ id: `deferred:${id}`, cancelled: true });
      expect((await first.runtime.engine.getTask(id, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
      const secondId = await first.schedules.schedule(replacement.id, { ...request, requestId: "current-root" }); await sleeping(first, secondId);
      await replacement.commit(async tx => { (await tx.doc(ProductChat, replacement.id)).phase = "deleted"; }, bg);
      await first.view.cancelDeleted(row.id, rowIdentity(row)); f.store.remove(row.id);
      expect((await first.runtime.engine.getTask(secondId, bg))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
      expect(first.view.summaries()).toEqual({});
      await first.close(); const reopened = await f.start(); f.clock.advance(100000); reopened.runtime.resume(); await reopened.view.refresh();
      expect(reopened.view.list(row.id).waits).toEqual([]);
      expect((await reopened.schedules.list(c.id))[0]?.last).toBeUndefined();
    } finally { await f.close(); }
  });

  it("immutable native payloads, stale source, forged mapping, orphan and admission drain fail closed", async () => {
    const f = await fixture(); try {
      const active = await f.start(), { row, c } = await f.chat(active, "chat");
      const request = spec(f.clock.now() + 10000), id = await active.schedules.schedule(c.id, request); await sleeping(active, id);
      expect(await active.schedules.schedule(c.id, request)).toBe(id);
      await expect(active.schedules.schedule(c.id, { ...request, title: "Changed" })).rejects.toThrow("conflict");
      const replacement = await forkProduct(active.runtime, row.id, rowIdentity(row), { publicId: row.id, rowIdentity: rowIdentity(row), creation: hash({ rewind: 2 }), replace: true });
      await expect(active.schedules.schedule(c.id, { ...request, requestId: "stale" })).rejects.toThrow("selected product root");
      // A source cannot acquire somebody else's privilege by a Directory edit alone.
      await active.runtime.engine.commit(async tx => { (await tx.doc(ConversationDirectory)).chats.push({ publicId: "forged", id: c.id }); }, bg);
      f.store.upsert({ ...row, id: "forged" });
      await expect(active.schedules.schedule(c.id, { ...request, requestId: "forged" })).rejects.toThrow();
      // Current archives are an explicit source-ownership witness, not an alias lookup.
      await replacement.commit(async tx => { (await tx.doc(ProductChat, replacement.id)).archives = []; }, bg);
      const binding = (await active.runtime.engine.snapshot(ScheduleRoots, bg))!.items[0]!;
      await expect(active.runtime.engine.commit(tx => f.product.resolve(tx, binding, id, "deliver"), bg)).rejects.toThrow("binding");
      f.drain(); await expect(active.schedules.schedule(replacement.id, { ...request, requestId: "drained" })).rejects.toThrow("stopped");
      await active.schedules.cancel(c.id, request.requestId);
    } finally { await f.close(); }
  });

  it("real native ToolTask until remains unavailable with no restricted evaluator; summaries contain only protocol fields", async () => {
    const f = await fixture(); try {
      const active = await f.start(), { row, c } = await f.chat(active, "chat");
      expect(active.waits.untilAvailable()).toBe(false);
      const call = await active.runtime.engine.commit(tx => tx.createTask(Caller, { tool: "schedule", args: { kind: "until", title: "Check", reminder: "context", code: "throw new Error('must not execute')", every_seconds: 300, max_checks: 1 } }, { conversationId: c.id, ownership: { kind: "conversation" } }), bg);
      const result = await active.runtime.engine.waitForTask(call, bg);
      expect(result.state.outcome.status).toBe("completed");
      if (result.state.outcome.status !== "completed") throw new Error("Caller failed");
      expect(result.state.outcome.result).toContain('unavailable');
      expect((await active.runtime.engine.snapshot(Schedules, c.id, bg))?.items ?? []).toEqual([]);
      const id = await active.schedules.schedule(c.id, spec(f.clock.now() + 10000)); await sleeping(active, id); await active.view.refresh();
      const dto = deferredWaitListResponseSchema.parse(active.view.list(row.id));
      expect(Object.keys(dto.waits[0]!).sort()).toEqual(["dueAt", "id", "status", "title"]);
      expect(active.view.summaries()).toEqual({ chat: { count: 1, nextDueAt: f.clock.now() + 10000 } });
    } finally { await f.close(); }
  });

  it("retires finished discovery roots across many rewinds without starving behind more than one active cohort", { tags: ["stress"], timeout: 60000 }, async () => {
    const f = await fixture(); try {
      const active = await f.start(), { row, c } = await f.chat(active, "chat");
      let selected = c;
      for (let i = 0; i < 348; i++) {
        const request = { ...spec(f.clock.now() + 10000), requestId: `root-${i}` };
        const task = await active.schedules.schedule(selected.id, request);
        await sleeping(active, task);
        if (i >= 128) await active.schedules.cancel(selected.id, request.requestId);
        selected = await forkProduct(active.runtime, row.id, rowIdentity(row), {
          publicId: row.id, rowIdentity: rowIdentity(row), creation: hash({ rootRetirement: i }), replace: true,
        });
      }
      const roots = (await active.runtime.engine.snapshot(ScheduleRoots, bg))!.items;
      expect(roots.length).toBeGreaterThanOrEqual(128);
      expect(roots.length).toBeLessThanOrEqual(132);
      await active.view.refresh();
      expect(active.view.list(row.id).waits).toHaveLength(128);
      await selected.commit(async tx => { (await tx.doc(ProductChat, selected.id)).phase = "deleted"; }, bg);
      await active.view.cancelDeleted(row.id, rowIdentity(row));
      expect(active.view.list(row.id).waits).toEqual([]);
    } finally { await f.close(); }
  });

  it("seconds uses persisted owned sleeper and message interruption ends wait without a schedule", async () => {
    const f = await fixture(); try {
      const active = await f.start(), { c } = await f.chat(active, "chat");
      const call = await active.runtime.engine.commit(tx => tx.createTask(Caller, { tool: "wait", args: { kind: "seconds", seconds: 60 } }, { conversationId: c.id, ownership: { kind: "conversation" } }), bg);
      active.runtime.resume();
      await expect.poll(async () => (await active.runtime.engine.inspect(bg)).tasks.some(t => t.record.kind === "promi.compat-wait-sleep" && t.state.kind === "sleeping")).toBe(true);
      await interruptNativeWaits(active.runtime.engine, c.id);
      const done = await active.runtime.engine.waitForTask(call, bg);
      expect(done.state.outcome.status).toBe("completed");
      if (done.state.outcome.status !== "completed") throw new Error("Caller failed");
      expect(done.state.outcome.result).toContain("cancelled");
      expect((await active.runtime.engine.snapshot(Schedules, c.id, bg))?.items ?? []).toEqual([]);
    } finally { await f.close(); }
  });
});
