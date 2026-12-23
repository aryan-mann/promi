import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { defineExtension, defineTool, schema, type EntryId } from "@promi/runtime/native";
import { openPromiRuntime } from "@promi/runtime/node";
import { ConversationDirectory } from "@promi/runtime";
import { freezeLegacy, importLegacyBatch } from "@promi/runtime/history";
import { SessionStore } from "../src/core/chats/session-store.js";
import { admitProduct, bg, configureProduct, forkProduct, hash, ProductChat, ready, rowIdentity } from "../src/core/system/product-tools/state.js";
import { HistoryImports } from "../src/core/chats/history-intent.js";
import { productQueue } from "../src/core/chats/queue.js";
import { productSnapshot } from "../src/core/chats/observation.js";

// UNRUN. Real native Harness + SQLite + product SessionStore + faux provider.
// These are kernel workflows, NOT claimed HTTP/full-service acceptance tests.
async function fixture(run: (f: Awaited<ReturnType<typeof build>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "promi-native-product-"));
  const f = await build(root);
  try { await run(f); } finally { await f.opened.close(); f.store.close(); await rm(root, { recursive: true, force: true }); }
}
async function build(root: string) {
  let effects = 0;
  const faux = fauxProvider({ tokensPerSecond: Infinity });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("echo", { text: "real native path" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("Finished"),
  ]);
  const models = createModels(); models.setProvider(faux.provider);
  const extension = defineExtension({ name: "product.test", tools: [defineTool({
    name: "echo", description: "Echo", replay: "safe", parameters: schema.obj({ text: schema.str() }),
    async execute(args) { effects++; return { output: [{ type: "text", text: args.text }] }; },
  })] });
  const opened = await openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") },
    { models, extensions: [extension], policy: () => ({ kind: "allow", revision: "fixture" }) });
  const store = SessionStore.load(join(root, "product.sqlite"), join(root, "legacy-index.json"));
  const row = { id: "test-chat", kind: "chat" as const, createdAt: 1, updatedAt: 1, title: "Product chat", sessionFile: "", cwd: root };
  const conversation = await opened.runtime.create(row.id, { cwd: root, model: { provider: "faux", modelId: "faux-1" } }, hash({ id: row.id }));
  await conversation.commit(async tx => { const state = await tx.doc(ProductChat, conversation.id); state.publicId = row.id; state.rowIdentity = rowIdentity(row); state.phase = "preparing"; }, bg);
  return { root, opened, runtime: opened.runtime, store, row, conversation, effects: () => effects };
}
async function publish(f: Awaited<ReturnType<typeof build>>) {
  f.store.upsert(f.row);
  await f.conversation.commit(async tx => { (await tx.doc(ProductChat, f.conversation.id)).phase = "ready"; }, bg);
}

describe("native product transaction boundaries (UNRUN)", () => {
  it("fences a genuinely prepared target, then executes the real native tool after product persistence", async () => fixture(async f => {
    const draft = { type: "input" as const, content: "Use echo", requestId: "message-1" };
    await expect(admitProduct(f.runtime, f.conversation, f.row.id, rowIdentity(f.row), draft)).rejects.toThrow("not ready");
    expect(f.effects()).toBe(0); expect(f.store.get(f.row.id)).toBeUndefined();
    await publish(f);
    const first = await admitProduct(f.runtime, f.conversation, f.row.id, rowIdentity(f.row), draft);
    expect(first.admitted).toBe(true);
    expect((await first.submission.wait(bg)).status).toBe("done"); expect(f.effects()).toBe(1);
    const same = await admitProduct(f.runtime, f.conversation, f.row.id, rowIdentity(f.row), draft);
    expect(same.admitted).toBe(false);
    expect(same.submission.id).toBe(first.submission.id);
    await expect(admitProduct(f.runtime, f.conversation, f.row.id, rowIdentity(f.row), { ...draft, content: "different" })).rejects.toThrow("another intent");
    expect(f.effects()).toBe(1);
  }));

  it("blocks submit, configure, queue mutation and forks during a persisted partial import", async () => fixture(async f => {
    await publish(f);
    await f.runtime.engine.commit(async tx => { (await tx.doc(HistoryImports)).items.push({ publicId: f.row.id, rowIdentity: rowIdentity(f.row), hash: "a".repeat(64), selected: null, source: join(f.root, "offline.jsonl"), sourceSessionFile: "preserved.jsonl", bytes: 0, root: f.conversation.id, active: null, phase: "importing" }); }, bg);
    await expect(admitProduct(f.runtime, f.conversation, f.row.id, rowIdentity(f.row), { type: "input", content: "Never run", requestId: "blocked" })).rejects.toThrow("import");
    await expect(configureProduct(f.runtime, f.row.id, rowIdentity(f.row), { thinkingLevel: "off" }, () => {})).rejects.toThrow("import");
    await expect(productQueue(f.runtime.engine, f.conversation, f.row.id, rowIdentity(f.row), () => {}).reorder([])).rejects.toThrow("import");
    await expect(forkProduct(f.runtime, f.row.id, rowIdentity(f.row), { publicId: "fork", rowIdentity: "other", creation: "a".repeat(64) })).rejects.toThrow("import");
    expect(f.effects()).toBe(0);
  }));

  it("atomically rebinds a native fork and rejects a stale observer command capability", async () => fixture(async f => {
    await publish(f);
    const marker = await f.conversation.commit(tx => tx.appendEntry(f.conversation.id, { kind: "product.note", data: { text: "data only" } }), bg);
    const replacement = await forkProduct(f.runtime, f.row.id, rowIdentity(f.row), { publicId: f.row.id, rowIdentity: rowIdentity(f.row), creation: hash({ rewind: marker.id }), at: marker.id, replace: true });
    expect((await f.runtime.conversation(f.row.id)).id).toBe(replacement.id);
    expect(replacement.id).not.toBe(f.conversation.id);
    await expect(admitProduct(f.runtime, f.conversation, f.row.id, rowIdentity(f.row), { type: "input", content: "stale", requestId: "stale" })).rejects.toThrow("branch changed");
    expect((await replacement.entries({ order: "ascending" }, 10, undefined, bg)).items.map(e => e.id)).toContain(marker.id);
    expect(f.effects()).toBe(0);
  }));

  it("imports only offline data, retains source metadata, and projects automation as non-human", async () => fixture(async f => {
    const source = join(f.root, "offline", "snapshot.jsonl"); await mkdir(join(f.root, "offline"));
    const data = [
      { type: "session", version: 3, id: "legacy", timestamp: "2026-01-01T00:00:00.000Z", cwd: f.root },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "An old human message", timestamp: 1 } },
    ].map(e => JSON.stringify(e)).join("\n") + "\n";
    await writeFile(source, data); const frozen = await freezeLegacy(source);
    let result;
    do { result = await importLegacyBatch(f.runtime.engine, f.conversation.id, source, bg, { batchSize: 1 }); } while (!result.sealed);
    expect(f.effects()).toBe(0); expect(result.active).not.toBeNull();
    const active = result.active!;
    f.store.upsert({ ...f.row, sessionFile: source });
    await f.runtime.engine.commit(async tx => {
      const directory = await tx.doc(ConversationDirectory); directory.chats.find(c => c.publicId === f.row.id)!.id = active;
      const state = await tx.doc(ProductChat, active); state.publicId = f.row.id; state.rowIdentity = rowIdentity(f.row); state.phase = "ready"; state.legacy = true;
    }, bg);
    expect(f.store.get(f.row.id)?.sessionFile).toBe(source);
    const chat = await f.runtime.conversation(f.row.id);
    await chat.commit(tx => tx.appendEntry(active, { kind: "promi.automation", data: { runId: "run-1" }, model: [{ role: "user", content: "Scheduled task", timestamp: 2 }] }), bg);
    const watch = await chat.watch(bg);
    try {
      const projection = productSnapshot(watch.value, f.store.get(f.row.id)!, 1);
      expect(projection.transcript).toContainEqual(expect.objectContaining({
        role: "notification", notificationKind: "automation-start", title: "Automation started", content: "",
      }));
    }
    finally { await watch.stop(); }
    expect(frozen.bytes.toString("utf8")).toBe(data); expect(f.effects()).toBe(0);
  }));
});
