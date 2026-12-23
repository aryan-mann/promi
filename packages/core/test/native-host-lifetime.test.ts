import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createModels } from "@promi/runtime/models";
import { openPromiRuntime } from "@promi/runtime/node";
import type { TaskId } from "@promi/runtime/native";
import { createNativeHostOperations } from "../src/core/system/product-tools/host-operations.js";
import { ProductChat, bg, hash, rowIdentity } from "../src/core/system/product-tools/state.js";

// UNRUN native SQLite/private-closure lifetime contracts. No fake engine/service and no model request.
describe("native private host lifetime (UNRUN)", () => {
  it("cancels an owned host callback and stores only nonce correlation, never its private authority", async () => {
    const root = await mkdtemp(join(tmpdir(), "promi-host-lifetime-"));
    const host = createNativeHostOperations();
    const opened = await openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") }, {
      models: createModels(), extensions: [host.extension], policy: () => ({ kind: "deny", revision: "no-tools" }),
    });
    host.bind(opened.runtime.engine);
    try {
      const row = { id: "private-chat", kind: "chat", createdAt: 1 }, chat = await opened.runtime.create(row.id, {}, hash(row));
      await chat.commit(async tx => { const doc = await tx.doc(ProductChat, chat.id); doc.publicId = row.id; doc.rowIdentity = rowIdentity(row); doc.phase = "ready"; }, bg);
      const controller = new AbortController();
      let entered!: () => void; const active = new Promise<void>(resolve => { entered = resolve; });
      const privateAuthority = "PRIVATE-CANARY-DO-NOT-PERSIST";
      const action = host.run(chat, row.id, rowIdentity(row), async (r) => {
        // Private authority is an actual host closure, not a task/tool parameter or receipt.
        if (!privateAuthority) throw new Error("No private authority");
        entered(); await new Promise<void>((_resolve, reject) => { r.signal.addEventListener("abort", () => reject(new Error("Stopped")), { once: true }); });
      }, () => {}, controller.signal);
      const rejected = expect(action).rejects.toThrow();
      await active; controller.abort(); await rejected;
      const tasks = await opened.runtime.engine.commit(tx => tx.scanTasks({ conversationId: chat.id }, 100), bg);
      expect(tasks.items.length).toBeGreaterThan(0);
      expect(tasks.items.every(t => t.state.status === "terminal")).toBe(true);
      expect(JSON.stringify(tasks.items)).not.toContain(privateAuthority);
      expect(tasks.items.every(t => typeof t.input === "object" && t.input !== null && !Array.isArray(t.input) && Object.keys(t.input).join(",") === "nonce")).toBe(true);
    } finally { await opened.close(); await rm(root, { recursive: true, force: true }); }
  });

  it("abandons a recovered action instead of recreating its private closure or replaying it", async () => {
    const root = await mkdtemp(join(tmpdir(), "promi-host-restart-")), paths = { databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") };
    const first = createNativeHostOperations();
    let opened = await openPromiRuntime(paths, { models: createModels(), extensions: [first.extension], policy: () => ({ kind: "deny", revision: "no-tools" }) });
    first.bind(opened.runtime.engine);
    let task: TaskId | undefined, entered!: () => void, effects = 0;
    const active = new Promise<void>(resolve => { entered = resolve; });
    try {
      const row = { id: "restart-chat", kind: "chat", createdAt: 1 }, chat = await opened.runtime.create(row.id, {}, hash(row));
      await chat.commit(async tx => { const doc = await tx.doc(ProductChat, chat.id); doc.publicId = row.id; doc.rowIdentity = rowIdentity(row); doc.phase = "ready"; }, bg);
      const action = first.run(chat, row.id, rowIdentity(row), async r => {
        effects++; task = r.taskId; entered();
        await new Promise<void>((_resolve, reject) => { r.signal.addEventListener("abort", () => reject(new Error("Host closed")), { once: true }); });
      }, () => {});
      const rejected = expect(action).rejects.toThrow(); await active; await opened.close(); await rejected;
      const second = createNativeHostOperations();
      opened = await openPromiRuntime(paths, { models: createModels(), extensions: [second.extension], policy: () => ({ kind: "deny", revision: "no-tools" }) });
      second.bind(opened.runtime.engine); opened.runtime.resume();
      if (!task) throw new Error("Native task never entered");
      const receipt = await opened.runtime.engine.waitForTask(task, bg);
      expect(receipt.state.outcome.status).not.toBe("completed"); expect(effects).toBe(1);
    } finally { await opened.close(); await rm(root, { recursive: true, force: true }); }
  });
});
