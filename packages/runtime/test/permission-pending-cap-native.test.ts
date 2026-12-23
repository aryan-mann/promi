import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as bg } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { PromiRuntime } from "../src/runtime";

// UNRUN: real native pending-cap workflow. Requires native parallel tool scheduling;
// do not replace a native concurrency restriction with synthetic permission receipts.
it("backpressures the 1001st actual permission request without pruning 1000 pending owners", { tags: ["stress"], timeout: 240000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-permission-pending-cap-"));
  let effects = 0;
  const tool = defineTool({ name: "effect", description: "Count", replay: "safe", parameters: obj({}), async execute() { effects++; return {}; } });
  const faux = fauxProvider({ tokensPerSecond: Infinity });
  faux.setResponses([fauxAssistantMessage(Array.from({ length: 1001 }, () => fauxToolCall("effect", {})), { stopReason: "toolUse" })]);
  const models = createModels(); models.setProvider(faux.provider);
  const runtime = await PromiRuntime.open(await openNodeSqliteStorage(join(root, "native.sqlite")), {
    models, extensions: [defineExtension({ name: "test.cap", tools: [tool] })],
    policy: () => ({ kind: "ask", revision: "v1", summary: "Count", ttlMs: 86400000 }),
    settings: { retry: { maxRetries: 0 }, compaction: { enabled: false } },
  });
  try {
    const chat = await runtime.create("owner", { model: { provider: "faux", modelId: "faux-1" }, maxTurns: 1 });
    const run = await runtime.submit("owner", { type: "input", content: "Count", requestId: "batch" });
    await expect.poll(async () => (await runtime.pendingPermissions("owner")).filter(p => p.status === "pending").length, { timeout: 60000 }).toBe(1000);
    const pending = await runtime.pendingPermissions("owner");
    expect(effects).toBe(0); expect(pending).toHaveLength(1000);
    for (const receipt of pending) await runtime.decide("owner", receipt.id, "allow");
    await run.wait(bg); await chat.waitForIdle(bg);
    expect(effects).toBe(1000);
    let sawBackpressure = false, cursor;
    do {
      const page = await chat.entries({}, 100, cursor, bg);
      sawBackpressure ||= JSON.stringify(page.items).includes("Permission active receipt limit reached");
      cursor = page.next;
    } while (cursor);
    expect(sawBackpressure).toBe(true);
  } finally { await runtime.close(); await rm(root, { recursive: true, force: true }); }
});
