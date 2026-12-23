// UNRUN. Real manager -> native security wrapper/policy -> real ToolTask -> scratch SQLite.
// Registry/DAO boundary only: the metadata caller resolver below is a fixture, NOT production
// root/child/page ownership, browser approval, private Models or app security integration.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { createModels } from "@promi/runtime/testing";
import { AssistantEntry, context, MemoryStorage, ToolTask, type JsonObject } from "@promi/runtime/native";
import { afterEach, describe, expect, it } from "vitest";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { todoBoardMetadataService } from "../src/features/todo-board/host.js";

const ctx = context.BACKGROUND_CONTEXT;
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const bundled = resolve(import.meta.dirname, "../../built-in-plugins/todo-board");
async function fixture(consent = true, compiled = false) {
  const root = mkdtempSync(join(tmpdir(), "native-board-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const plugin = compiled ? join(root, "core/built-in-plugins/todo-board") : join(root, "source");
  if (compiled) cpSync(resolve(import.meta.dirname, "../dist"), join(root, "core"), { recursive: true });
  else cpSync(bundled, plugin, { recursive: true });
  // Share the host's compiled SDK/TypeBox, outside the immutable source inventory. No installs,
  // plugin-local SDKs, replaced factory, captured registration or replacement Models.
  mkdirSync(join(root, "node_modules/@promi"), { recursive: true });
  symlinkSync(resolve(dirname(fileURLToPath(import.meta.resolve("@promi/runtime/plugins"))), ".."), join(root, "node_modules/@promi/runtime"));
  symlinkSync(resolve(import.meta.dirname, "../node_modules/typebox"), join(root, "node_modules/typebox"));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanups.push(() => config.close());
  config.setPluginOverride("todo-board", true);
  let manager!: NativePluginManager;
  let mutationAllowed = true, callerReady = true, fromPage = false, currentSource = true;
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [],
    policy: async (call, _conversation, context, _phase, taskId) => {
      const decision = await manager.toolAuthority(call, taskId, context);
      const kind = call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments) ? call.arguments.kind : undefined;
      const read = call.name === "todo_board" && (kind === "list" || kind === "get");
      return { kind: decision.allowed && (read || mutationAllowed) ? "allow" : "deny", revision: `${decision.revision}:${mutationAllowed}` };
    },
  });
  cleanups.push(() => runtime.engine.close(ctx));
  const { registry, secure } = runtime.pluginBindings();
  manager = new NativePluginManager(paths, config, { registry, secure, builtIns: [{ root: plugin }], consent: () => consent,
    withIdleRebind: async publish => { await runtime.engine.waitForIdle(ctx); await publish(); },
    services: { "todo-board.metadata": todoBoardMetadataService({ paths,
      source: () => currentSource ? manager.source("todo-board") : undefined,
      resolveCaller: async invocation => {
        // Assert a genuine currently running native task, but DO NOT claim this is product ownership.
        const task = await runtime.engine.getTask(invocation.taskId, ctx);
        if (!callerReady || !task || task.conversationId !== invocation.conversationId) throw new Error("Caller is not ready");
        return { chatId: "fixture-chat", fromPage, assertCurrent() { if (!callerReady) throw new Error("Caller changed"); } };
      },
    }) },
  });
  manager.bindHarness(runtime.engine); registry.install(manager.authorityExtension());
  cleanups.push(() => manager.close());
  await manager.reloadPlugins();
  const conversation = await runtime.create("fixture-chat", { cwd: root });
  let sequence = 0;
  /** One todo_board call; `kind` picks the operation. */
  async function call(kind: string, args: JsonObject = {}) {
    const name = "todo_board"; args = { kind, ...args };
    const callId = `board-${++sequence}`;
    const id = await runtime.engine.commit(async tx => {
      const assistant = await tx.appendEntry(AssistantEntry, conversation.id, { model: [{ role: "assistant",
        content: [{ type: "toolCall", id: callId, name, arguments: args }], api: "openai-responses", provider: "unused", model: "unused",
        stopReason: "toolUse", timestamp: 0,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      }] });
      return tx.createTask(ToolTask, { kind: "model", assistant: assistant.id, callId }, { conversationId: conversation.id, ownership: { kind: "conversation" } });
    }, ctx);
    runtime.engine.resume(); await runtime.engine.waitForTask(id, ctx); await runtime.engine.waitForIdle(ctx);
    const entries = await conversation.entries({ order: "ascending" }, 1000, undefined, ctx);
    const result = entries.items.flatMap(entry => entry.model ?? []).find(message => message.role === "toolResult" && message.toolCallId === callId);
    if (!result || result.role !== "toolResult") throw new Error("Missing real native tool result");
    return result;
  }
  const file = join(paths.stateDir, "todo.sqlite");
  function query(sql: string) { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } }
  return { root, plugin, paths, manager, call, file, query,
    denyMutation() { mutationAllowed = false; }, notReady() { callerReady = false; }, unknownSource() { currentSource = false; },
    page() { fromPage = true; },
  };
}

describe("bundled native Todo board registry/ToolTask/SQLite boundary (UNRUN)", () => {
  it.each([false, true])("loads source/compiled=%s native entry with unchanged metadata and no import-time allocation", async compiled => {
    const f = await fixture(true, compiled);
    expect(f.manager.isEnabled("todo-board"), f.manager.problem("todo-board")).toBe(true);
    expect(existsSync(f.file)).toBe(false);
    const current = JSON.parse(readFileSync(join(f.plugin, "plugin.json"), "utf8"));
    const { native, ...metadata } = current.extensions["com.promi"];
    expect(native).toEqual({ contract: 1, entry: "./com.promi/tools/main.mjs" });
    expect(metadata).toEqual(JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/todo-board-metadata.json"), "utf8")));
    expect(current.extensions["com.promi"].package).toBeUndefined();
    expect(current.extensions["com.promi"].defaultEnabled).toBe(false);
    expect(current.extensions["com.promi"].dataVersion).toBe(5);
    expect(f.manager.contributions()).toHaveLength(1);
    expect(current.extensions["com.promi"].contributions[0].permissions.tools).toEqual(expect.arrayContaining(["todo_board", "notify"]));
    expect((await f.call("list")).isError).toBe(false);
    expect(f.query("PRAGMA user_version")).toEqual([{ user_version: 5 }]);
  });
  it("executes add/move/rank/status/archive and rejects invalid arguments and conflicting rank", async () => {
    const f = await fixture();
    for (const [kind, args] of [
      ["add_section", { title: "Later" }],
      ["add", { title: "first", rank: 1 }],
      ["add", { title: "second" }],
      ["update", { ids: [2], section: "Later" }],
      ["rank", { ids: [2], before: 1 }],
      ["update", { ids: [2], status: "doing" }],
    ] as Array<[string, JsonObject]>) expect((await f.call(kind, args)).isError).toBe(false);
    expect(f.query("SELECT id, rank FROM cards ORDER BY rank")).toEqual([{ id: 2, rank: 1 }, { id: 1, rank: 2 }]);
    expect((await f.call("rank", { ids: [1], rank: 1, after: 2 })).isError).toBe(true);
    expect((await f.call("add", {})).isError).toBe(true);
    expect((await f.call("get", { ids: [999] })).isError).toBe(true);
    expect((await f.call("delete_section", { section: "Backlog" })).isError).toBe(true);
    // Done archives a card off the ranked list; setting it back to todo restores it unranked.
    expect((await f.call("update", { ids: [2], status: "done" })).isError).toBe(false);
    expect(f.query("SELECT rank FROM cards WHERE id = 2")).toEqual([{ rank: null }]);
    expect((await f.call("rank", { ids: [2] })).isError).toBe(true);
    expect((await f.call("update", { ids: [2], status: "todo" })).isError).toBe(false);
    expect(f.query("SELECT started_at, archived_at, rank FROM cards WHERE id = 2")).toEqual([{ started_at: null, archived_at: null, rank: null }]);
  });
  it("a native permission verdict denial prevents mutation (fixture policy, not product consent)", async () => {
    const f = await fixture(); await f.call("list"); f.denyMutation();
    expect((await f.call("add", { title: "denied" })).isError).toBe(true);
    expect(f.query("SELECT * FROM cards")).toEqual([]);
  });
  it("uses the fixture caller channel without accepting request-selected board paths", async () => {
    const f = await fixture();
    await f.call("add", { title: "model" });
    f.page(); await f.call("add", { title: "page" });
    const rows = f.query("SELECT connections FROM cards ORDER BY id");
    expect(rows).toEqual([{ connections: '[{"kind":"chat","chatId":"fixture-chat"}]' }, { connections: "[]" }]);
  });
  it.each(["notReady", "unknownSource"] as const)("fails closed for %s before opening SQLite", async kind => {
    const f = await fixture(); f[kind]();
    expect((await f.call("list")).isError).toBe(true); expect(existsSync(f.file)).toBe(false);
  });
  it("restored identical native source bytes cannot revive an old plugin authority", async () => {
    const f = await fixture();
    const entry = join(f.plugin, "com.promi/tools/main.mjs"), original = readFileSync(entry, "utf8");
    writeFileSync(entry, original + "\n// transient unapproved source\n");
    writeFileSync(entry, original);
    expect(readFileSync(entry, "utf8")).toBe(original);
    expect((await f.call("add", { title: "denied" })).isError).toBe(true);
    expect(existsSync(f.file)).toBe(false);
  });
  it("loads as a built-in without the code consent and fences changed-in-place source", async () => {
    // Todo board ships with Promi, so the code consent (denying here) isn't consulted.
    const denied = await fixture(false);
    expect(denied.manager.problem("todo-board")).toBeUndefined();
    expect(existsSync(denied.file)).toBe(false);
    const f = await fixture();
    writeFileSync(join(f.plugin, "changed.txt"), "unapproved bytes");
    expect((await f.call("add", { title: "denied" })).isError).toBe(true);
    expect(existsSync(f.file)).toBe(false);
    await f.manager.reloadPlugins(); expect(f.manager.problem("todo-board")).toContain("changed in place");
  });
  it("migrates a real scratch schema-1 board through the actual list ToolTask and preserves backup", async () => {
    const f = await fixture();
    const db = new DatabaseSync(f.file);
    db.exec(`CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, position INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX cards_by_column ON cards(status, position);
      INSERT INTO cards VALUES(1, 'legacy done', '', 'done', 0, 'x', 'x'); PRAGMA user_version = 1;`); db.close();
    expect((await f.call("list", { includeArchived: true })).isError).toBe(false);
    expect(f.query("PRAGMA user_version")).toEqual([{ user_version: 5 }]);
    expect(f.query("SELECT title, rank, archived_at FROM cards")).toEqual([{ title: "legacy done", rank: null, archived_at: "x" }]);
    const backup = new DatabaseSync(`${f.file}.v1-backup`, { readOnly: true });
    try { expect(backup.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 }); }
    finally { backup.close(); }
  });
});
