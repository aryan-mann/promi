import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as bg } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { PromiRuntime } from "../src/runtime";
import { createSchedules, type Schedule } from "../src/schedules";
import type { PermissionPolicy } from "../src/permissions";

// UNRUN: real Harness/SQLite workflows, not HTTP/full-service acceptance.
const allow: PermissionPolicy = () => ({ kind: "allow", revision: "test" });
function models(steps: FauxResponseStep[]) {
  const faux = fauxProvider({ tokensPerSecond: Infinity }); faux.setResponses(steps);
  const result = createModels(); result.setProvider(faux.provider); return result;
}
const settings = { retry: { maxRetries: 0 }, compaction: { enabled: false } };
const N = 1005;
it("retires >1000 independent schedule identities, preserves retry/conflict after SQLite reopen, retains active backpressure", { tags: ["stress"], timeout: 180000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-retention-schedules-")), file = join(root, "native.sqlite");
  const make = async () => {
    const schedules = createSchedules();
    const runtime = await PromiRuntime.open(await openNodeSqliteStorage(file), { models: models([]), settings, extensions: [schedules.extension], policy: allow });
    runtime.bindLifecycle(schedules); return { runtime, schedules };
  };
  let opened = await make();
  const at = Date.now() + 86400000;
  const spec = (id: string): Schedule => ({ kind: "once", requestId: id, title: "Later", reminder: "Not yet", at });
  try {
    const owner = await opened.runtime.create("owner");
    const first = await opened.schedules.schedule(owner.id, spec("old"));
    await opened.schedules.cancel(owner.id, "old");
    for (let i = 0; i < N; i++) {
      await opened.schedules.schedule(owner.id, spec(`done-${i}`));
      await opened.schedules.cancel(owner.id, `done-${i}`);
    }
    expect((await opened.schedules.list(owner.id)).length).toBeLessThan(1000);
    await opened.runtime.close(); opened = await make();
    expect(await opened.schedules.schedule(owner.id, spec("old"))).toBe(first);
    await expect(opened.schedules.schedule(owner.id, { ...spec("old"), reminder: "Changed" })).rejects.toThrow("conflict");
    expect((await opened.runtime.engine.getTask(first, bg))?.state.status).toBe("terminal");
    for (let i = 0; i < 1000; i++) await opened.schedules.schedule(owner.id, spec(`live-${i}`));
    await expect(opened.schedules.schedule(owner.id, spec("overflow"))).rejects.toThrow("active");
    expect(await opened.schedules.schedule(owner.id, spec("live-0"))).toBeDefined();
    await opened.schedules.cancel(owner.id, "live-0");
    expect(await opened.schedules.schedule(owner.id, spec("overflow"))).toBeDefined();
  } finally { await opened.runtime.close(); await rm(root, { recursive: true, force: true }); }
});

it("archives >1000 terminal permission owners without losing the old decision or replay authority checks", { tags: ["stress"], timeout: 240000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-retention-permission-")), file = join(root, "native.sqlite");
  let effects = 0;
  const tool = defineTool({ name: "effect", description: "Count", replay: "safe", parameters: obj({}), execute: async () => { effects++; return {}; } });
  const extensions = [defineExtension({ name: "test.retention", tools: [tool] })];
  const policy: PermissionPolicy = () => ({ kind: "ask", revision: "v1", summary: "Count one", ttlMs: 86400000 });
  let runtime = await PromiRuntime.open(await openNodeSqliteStorage(file), { models: models(Array.from({ length: N }, () => [fauxAssistantMessage(fauxToolCall("effect", {}), { stopReason: "toolUse" }), fauxAssistantMessage("Done")]).flat()), extensions, policy, settings });
  let oldest = "";
  try {
    await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" } });
    for (let i = 0; i < N; i++) {
      const run = await runtime.submit("owner", { type: "input", content: "Count", requestId: `intent-${i}` });
      let id = "";
      await expect.poll(async () => { id = (await runtime.pendingPermissions("owner")).find(p => p.status === "pending")?.id ?? ""; return !!id; }).toBe(true);
      oldest ||= id;
      await runtime.decide("owner", id, "allow");
      await run.wait(bg); await (await runtime.conversation("owner")).waitForIdle(bg);
    }
    expect(effects).toBe(N);
    expect((await runtime.pendingPermissions("owner")).length).toBeLessThan(1000);
    await runtime.close();
    runtime = await PromiRuntime.open(await openNodeSqliteStorage(file), { models: models([]), extensions, policy, settings });
    await runtime.decide("owner", oldest, "allow");
    await expect(runtime.decide("owner", oldest, "deny")).rejects.toThrow("conflicts");
    const retry = await runtime.submit("owner", { type: "input", content: "Count", requestId: "intent-0" });
    await retry.wait(bg);
    await expect(runtime.submit("owner", { type: "input", content: "Changed", requestId: "intent-0" })).rejects.toThrow("another intent");
    expect(effects).toBe(N);
  } finally { await runtime.close(); await rm(root, { recursive: true, force: true }); }
});

