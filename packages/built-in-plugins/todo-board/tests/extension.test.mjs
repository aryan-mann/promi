// Deterministic unit tests for plugin logic, not Promi integration or page permissions.
// PROMI_CHECKOUT=/absolute/path/to/promi-checkout node --test tests/extension.test.mjs
// Only synthetic databases under node:os.tmpdir() are accepted. No default checkout or real DB input.
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, describe, test } from "node:test";

const checkout = process.env.PROMI_CHECKOUT;
if (!checkout || !isAbsolute(checkout)) throw new Error("PROMI_CHECKOUT must explicitly name an absolute Promi checkout path");
if (process.env.TODO_DB !== undefined) throw new Error("These unit tests accept synthetic fixtures only; unset TODO_DB");
const root = mkdtempSync(join(tmpdir(), "todo-board-unit-"));
const stateDir = join(root, "profiles", "primary", "state");
const database = join(stateDir, "todo.sqlite");
// DATA tests keep all fixtures in scratch; there is no standalone-host fallback.
process.env.HOME = join(root, "home");
process.env.USERPROFILE = process.env.HOME;
process.env.PROMI_PROFILE_HOME = join(root, "profiles", "primary");
mkdirSync(process.env.HOME, { recursive: true });

let createBoard;
let databasePath;
let harness;

// DATA-only fixture adapter. There is no extension, registry, API double, SDK or security claim here.
function makeHarness(info = { host: "promi", stateDir }) {
  const h = { info };
  const board = () => createBoard(h.info?.stateDir);
  h.references = event => board().references(event);
  h.suggestions = query => board().suggestions(query);
  // One todo_board tool; the first argument names its operation (kind).
  h.call = (kind, input, id) => {
    const tool = board().tools.find(item => item.name === "todo_board");
    if (!tool) throw new Error("Unknown data operation");
    return tool.execute({ kind, ...input }, { chatId: h.info?.chatId, fromPage: id.startsWith("promi-page-") });
  };
  return h;
}

before(async () => {
  ({ createBoard, databasePath } = await import(join(checkout,
    "packages/built-in-plugins/todo-board/com.promi/tools/data.ts")));
});
after(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(join(root, "profiles"), { recursive: true, force: true });
  rmSync(join(root, "standalone"), { recursive: true, force: true });
  harness = makeHarness();
});

async function callOn(h, name, input = {}, id = "call") {
  const output = await h.call(name, input, id);
  return { text: output.content[0].text, board: output.structuredContent };
}
const call = (name, input = {}, id = "call") => callOn(harness, name, input, id);
const byId = (board, id) => board.cards.find((card) => card.id === id);
const ranked = (board) => board.cards.filter((card) => card.rank !== undefined).sort((a, b) => a.rank - b.rank).map((card) => card.id);
const chats = (card) => card.connections.filter((item) => item.kind === "chat").map((item) => item.chatId);

function inspect(file, read) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON");
    return read(db);
  } finally {
    db.close();
  }
}

/** Synthetic legacy boards: no user data is ever imported or copied. */
function seedLegacy(file, version = 3) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    if (version === 1) {
      db.exec(`
        CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, position INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE INDEX cards_by_column ON cards (status, position);
        INSERT INTO cards VALUES
          (1, 'todo', '', 'todo', 0, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
          (2, 'doing', '', 'doing', 0, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
          (3, 'done', '', 'done', 0, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
          (4, 'blocked', '', 'blocked', 0, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z');
      `);
    } else {
      const connectionColumn = version >= 3 ? ", connections TEXT NOT NULL DEFAULT '[]'" : "";
      const connectionValue = version >= 3 ? ", '[]'" : "";
      db.exec(`
        CREATE TABLE sections (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT NOT NULL DEFAULT 'gray', position INTEGER NOT NULL, collapsed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
        CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, section_id INTEGER NOT NULL REFERENCES sections (id), title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL${connectionColumn});
        CREATE INDEX cards_by_section ON cards (section_id, archived_at, position);
        INSERT INTO sections VALUES (1, 'Todo', 'blue', 2, 1, 'x'), (2, 'Doing', 'amber', 0, 0, 'x'), (3, 'Done', 'green', 1, 0, 'x'), (4, 'Ongoing', 'teal', 3, 0, 'x');
        INSERT INTO cards VALUES
          (1, 1, 'todo b', '', 1, NULL, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'${connectionValue}),
          (2, 1, 'todo a', '', 0, NULL, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'${connectionValue}),
          (3, 2, 'doing', '', 0, NULL, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'${connectionValue}),
          (4, 3, 'done', '', 0, NULL, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'${connectionValue}),
          (5, 3, 'old', '', 1, '2026-10-02T00:00:00Z', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'${connectionValue}),
          (6, 4, 'ongoing', '', 0, NULL, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'${connectionValue});
      `);
      if (version === 4) {
        db.exec(`ALTER TABLE cards ADD COLUMN rank INTEGER;
          UPDATE cards SET rank = CASE id WHEN 3 THEN 1 WHEN 2 THEN 2 WHEN 1 THEN 3 WHEN 4 THEN 4 WHEN 6 THEN 5 END;
          UPDATE sections SET collapsed = lower(title) IN ('done', 'ongoing');
          CREATE INDEX cards_by_rank ON cards (archived_at, rank);`);
      }
    }
    db.exec(`PRAGMA user_version = ${version}`);
  } finally {
    db.close();
  }
}

describe("DATA-only storage location and lazy allocation (not host authority)", () => {
  test("an explicit absolute directory is required, with no ambient fallback", async () => {
    assert.equal(databasePath(stateDir), database);
    for (const value of [undefined, 42, "relative/state", `${stateDir}\0`]) {
      assert.throws(() => databasePath(value), /absolute state directory/);
      await assert.rejects(callOn(makeHarness({ stateDir: value }), "list"), /state directory/);
    }
    assert.equal(existsSync(stateDir), false);
    assert.equal(existsSync(join(root, "standalone", "state")), false);
  });
  test("inventory and ordinary prompts allocate nothing; real reads allocate privately", async () => {
    assert.deepEqual(createBoard().tools.map(tool => tool.name), ["todo_board"]);
    assert.equal(harness.references({}), undefined);
    assert.equal(harness.references({ prompt: undefined }), undefined);
    assert.equal(harness.references({ prompt: "ordinary question" }), undefined);
    assert.equal(existsSync(stateDir), false);
    const { text } = await call("list");
    assert.ok(text.includes(`Todo board (${database})`));
    assert.equal(existsSync(database), true);
    assert.equal(existsSync(join(root, "standalone", "state")), false);
  });
  test("separate DATA instances isolate tools, references and suggestions", async () => {
    const other = makeHarness({ stateDir: join(root, "profiles", "second", "state") });
    await call("add", { title: "primary", rank: 1 });
    await callOn(other, "add", { title: "second" });
    assert.deepEqual((await call("list")).board.cards.map(c => c.title), ["primary"]);
    assert.deepEqual((await callOn(other, "list")).board.cards.map(c => c.title), ["second"]);
    assert.match(harness.references({ prompt: "@todo#1" }).message.content, /"primary"/);
    assert.match(other.references({ prompt: "@todo#1" }).message.content, /"second"/);
    assert.match(other.suggestions("")[0].description, /second/);
    assert.equal(other.suggestions("missing").length, 0);
  });
});

describe("synthetic migrations and file permissions", () => {
  test("versions 1–4 migrate to schema 5 with an unchanged logical backup", async () => {
    for (const version of [1, 2, 3, 4]) {
      const dir = join(root, "profiles", `legacy-${version}`, "state");
      const file = join(dir, "todo.sqlite");
      seedLegacy(file, version);
      const original = inspect(file, (db) => db.prepare("SELECT * FROM cards ORDER BY id").all());
      const { board } = await callOn(makeHarness({ host: "promi", stateDir: dir }), "list", { includeArchived: true });
      assert.equal(inspect(file, (db) => db.prepare("PRAGMA user_version").get().user_version), 5);
      assert.equal(inspect(file, (db) => db.prepare("PRAGMA journal_mode").get().journal_mode), "delete");
      assert.equal(board.cards.length, original.length);
      assert.deepEqual(inspect(`${file}.v${version}-backup`, (db) => db.prepare("SELECT * FROM cards ORDER BY id").all()), original);
      assert.equal(inspect(`${file}.v${version}-backup`, (db) => db.prepare("PRAGMA user_version").get().user_version), version);
      if (process.platform !== "win32") {
        assert.equal(statSync(file).mode & 0o777, 0o600);
        assert.equal(statSync(`${file}.v${version}-backup`).mode & 0o777, 0o600);
      }
    }
  });

  test("old column order becomes dense rank, while Todo/Doing/Done become statuses", async () => {
    seedLegacy(database);
    const { board } = await call("list", { includeArchived: true });
    assert.deepEqual(ranked(board), [3, 2, 1, 6]);
    assert.deepEqual(board.sections.map((s) => [s.title, s.collapsed]), [["Backlog", false], ["Ongoing", true]]);
    assert.deepEqual([1, 2, 3].map((id) => [byId(board, id).section, byId(board, id).status]), [[0, "todo"], [0, "todo"], [0, "doing"]]);
    assert.deepEqual([4, 5].map((id) => [byId(board, id).status, byId(board, id).rank]), [["done", undefined], ["done", undefined]]);
    assert.equal(byId(board, 6).section, 4);
  });

  test("keeps the card id counter so deleted ids are not reused", async () => {
    seedLegacy(database);
    const db = new DatabaseSync(database);
    db.exec("UPDATE sqlite_sequence SET seq = 9 WHERE name = 'cards'");
    db.close();
    const { board } = await call("add", { title: "new" });
    assert.equal(Math.max(...board.cards.map((card) => card.id)), 10);
  });

  test("tightens existing database and old backup permissions without replacing the backup", { skip: process.platform === "win32" }, async () => {
    seedLegacy(database);
    chmodSync(database, 0o644);
    await call("list");
    const backup = `${database}.v3-backup`;
    const original = inspect(backup, (db) => db.prepare("SELECT * FROM cards ORDER BY id").all());
    chmodSync(database, 0o644);
    chmodSync(backup, 0o644);
    await call("list");
    assert.equal(statSync(database).mode & 0o777, 0o600);
    assert.equal(statSync(backup).mode & 0o777, 0o600);
    assert.deepEqual(inspect(backup, (db) => db.prepare("SELECT * FROM cards ORDER BY id").all()), original);
  });

  test("permission hardening refuses symlinked databases and backups without changing targets", { skip: process.platform === "win32" }, async () => {
    const target = join(root, "synthetic-other", "target.sqlite");
    seedLegacy(target);
    chmodSync(target, 0o644);
    mkdirSync(stateDir, { recursive: true });
    symlinkSync(target, database);
    await assert.rejects(call("list"), /regular file/);
    assert.equal(statSync(target).mode & 0o777, 0o644);
    assert.equal(inspect(target, (db) => db.prepare("PRAGMA user_version").get().user_version), 3);
    rmSync(database);
    seedLegacy(database);
    symlinkSync(target, `${database}.v3-backup`);
    await assert.rejects(call("list"), /regular file/);
    assert.equal(statSync(target).mode & 0o777, 0o644);
    assert.equal(inspect(target, (db) => db.prepare("PRAGMA user_version").get().user_version), 3);
    assert.equal(inspect(database, (db) => db.prepare("PRAGMA user_version").get().user_version), 3);
    rmSync(join(root, "synthetic-other"), { recursive: true, force: true });
  });

  test("a fresh board is private, uses rollback journaling and rejects newer schemas", async () => {
    await call("list");
    if (process.platform !== "win32") assert.equal(statSync(database).mode & 0o777, 0o600);
    assert.equal(inspect(database, (db) => db.prepare("PRAGMA journal_mode").get().journal_mode), "delete");
    const db = new DatabaseSync(database);
    db.exec("PRAGMA user_version = 99");
    db.close();
    await assert.rejects(call("list"), /newer Todo board/);
    assert.equal(inspect(database, (db) => db.prepare("PRAGMA user_version").get().user_version), 99);
  });
});

describe("ranking and status", () => {
  test("new cards are in Backlog unranked unless a section, rank or status is supplied", async () => {
    await call("add_section", { title: "Later" });
    await call("add", { title: "one" });
    const { board, text } = await call("add", { title: "two", section: "Later", rank: 1, status: "doing" });
    assert.deepEqual([byId(board, 1).section, byId(board, 1).rank, byId(board, 1).status], [0, undefined, "todo"]);
    assert.deepEqual([byId(board, 2).rank, byId(board, 2).status], [1, "doing"]);
    // A change reports only the cards it touched.
    assert.equal(text, "Added:\n#2 two · Later · in progress, rank 1");
  });

  test("rank, before, after and unrank maintain one dense order", async () => {
    for (const title of ["a", "b", "c", "d"]) await call("add", { title });
    let { board } = await call("rank", { ids: [1, 2, 3] });
    assert.deepEqual(ranked(board), [1, 2, 3]);
    ({ board } = await call("rank", { ids: [4], before: 2 }));
    assert.deepEqual(ranked(board), [1, 4, 2, 3]);
    ({ board } = await call("rank", { ids: [1], after: 3 }));
    assert.deepEqual(ranked(board), [4, 2, 3, 1]);
    ({ board } = await call("rank", { ids: [3], rank: 10000 }));
    assert.deepEqual(ranked(board), [4, 2, 1, 3]);
    ({ board } = await call("rank", { ids: [2], unrank: true }));
    assert.deepEqual(ranked(board), [4, 1, 3]);
    assert.equal(byId(board, 2).rank, undefined);
    await assert.rejects(call("rank", { ids: [1], before: 2 }), /not ranked/);
    await assert.rejects(call("rank", { ids: [1], rank: 1, after: 3 }), /only one/);
  });

  test("moving keeps rank; rank places cards; Backlog means none", async () => {
    await call("add_section", { title: "Later" });
    for (const title of ["a", "b", "c"]) await call("add", { title, rank: 10000 });
    let { board } = await call("update", { ids: [3], section: "Later" });
    assert.equal(byId(board, 3).section, board.sections.find((s) => s.title === "Later").id);
    assert.deepEqual(ranked(board), [1, 2, 3]);
    await call("update", { ids: [1], section: "Later" });
    ({ board } = await call("rank", { ids: [1], after: 3 }));
    assert.deepEqual(ranked(board), [2, 3, 1]);
    ({ board } = await call("update", { ids: [1], section: "backlog" }));
    assert.equal(byId(board, 1).section, 0);
    ({ board } = await call("update", { ids: [3], section: "0" }));
    assert.equal(byId(board, 3).section, 0);
  });

  test("in progress keeps rank; done drops it; reopening is unranked", async () => {
    for (const title of ["a", "b", "c"]) await call("add", { title, rank: 10000 });
    let { board, text } = await call("update", { ids: [2], status: "doing" });
    assert.deepEqual([byId(board, 2).status, byId(board, 2).rank], ["doing", 2]);
    assert.ok(byId(board, 2).startedAt);
    assert.match(text, /^Marked in progress:\n#2 b/);
    ({ board } = await call("update", { ids: [2], status: "done" }));
    assert.deepEqual([byId(board, 2).status, byId(board, 2).archived, byId(board, 2).rank, byId(board, 2).startedAt], ["done", true, undefined, undefined]);
    assert.deepEqual(ranked(board), [1, 3]);
    await assert.rejects(call("rank", { ids: [2] }), /done/);
    ({ board } = await call("update", { ids: [2], status: "todo" }));
    assert.deepEqual([byId(board, 2).status, byId(board, 2).rank], ["todo", undefined]);
  });

  test("archive marks done; restoring clears progress; deleting closes rank gaps", async () => {
    for (const title of ["a", "b", "c"]) await call("add", { title, rank: 10000, status: "doing" });
    let { board } = await call("update", { ids: [2], status: "done" });
    assert.deepEqual(ranked(board), [1, 3]);
    assert.equal(byId(board, 2).status, "done");
    ({ board } = await call("update", { ids: [2], status: "todo" }));
    assert.deepEqual([byId(board, 2).status, byId(board, 2).rank, byId(board, 2).archived], ["todo", undefined, false]);
    ({ board } = await call("delete", { ids: [1] }));
    assert.equal(byId(board, 3).rank, 1);
  });
});

describe("sections and external SQL", () => {
  test("Backlog can be hidden but not renamed, deleted or duplicated", async () => {
    let { board } = await call("update_section", { section: "Backlog", collapsed: true });
    assert.deepEqual(board.sections[0], { id: 0, title: "Backlog", color: "gray", position: -1, collapsed: true, backlog: true });
    await assert.rejects(call("update_section", { section: "Backlog", title: "Inbox" }), /only be hidden/);
    await assert.rejects(call("delete_section", { section: "Backlog" }), /built in/);
    await assert.rejects(call("add_section", { title: "backlog" }), /reserved/);
    ({ board } = await call("update_section", { section: "0", collapsed: false }));
    assert.equal(board.sections[0].collapsed, false);
  });

  test("deleting a section moves its cards to Backlog and preserves ranks", async () => {
    await call("add_section", { title: "Later" });
    await call("add", { title: "a", rank: 1 });
    await call("add", { title: "b", section: "Later", rank: 1 });
    const { board, text } = await call("delete_section", { section: "Later" });
    assert.deepEqual(ranked(board), [2, 1]);
    assert.equal(byId(board, 2).section, 0);
    assert.match(text, /Moved 1 card to Backlog/);
  });

  test("a mutation repairs rank gaps written directly with SQL", async () => {
    for (const title of ["a", "b", "c"]) await call("add", { title, rank: 10000 });
    const db = new DatabaseSync(database);
    db.exec("UPDATE cards SET rank = 50 WHERE id = 1; UPDATE cards SET rank = 7 WHERE id = 3");
    db.close();
    const { board } = await call("update", { ids: [2], notes: "x" });
    assert.deepEqual(ranked(board), [2, 3, 1]);
    assert.deepEqual(board.cards.map((card) => card.rank).sort((a, b) => a - b), [1, 2, 3]);
  });
});

describe("references and chat links", () => {
  test("references describe status, rank, connections and missing cards", async () => {
    harness.info.chatId = "chat-a";
    await call("add", { title: "ship it", rank: 1, status: "doing", connections: [{ kind: "uri", uri: "https://example.com/review/1" }] });
    const result = await harness.references({ prompt: "look at @todo#1 and @todo#9" });
    assert.match(result.message.content, /@todo#1 "ship it" in Backlog, in progress, ranked 1/);
    assert.match(result.message.content, /@todo#9: there is no such card/);
    assert.match(result.message.content, /- chat: chat-a/);
    assert.match(result.message.content, /https:\/\/example\.com\/review\/1/);
    assert.equal(result.message.display, false);
  });

  test("a model-added card links the calling chat but a page or linkChat false does not", async () => {
    harness.info.chatId = "chat-a";
    const added = await call("add", { title: "from chat" });
    assert.deepEqual(chats(byId(added.board, 1)), ["chat-a"]);
    assert.match(added.text, /linked to this chat/);
    const page = await call("add", { title: "from page" }, "promi-page-1234/0");
    assert.deepEqual(chats(byId(page.board, 2)), []);
    const skipped = await call("add", { title: "no link", linkChat: false });
    assert.deepEqual(chats(byId(skipped.board, 3)), []);
    delete harness.info.chatId;
    const plain = await call("add", { title: "no chat context" });
    assert.deepEqual(chats(byId(plain.board, 4)), []);
  });

  test("linkThisChat links and unlinks once per chat without removing other connections", async () => {
    harness.info.chatId = "chat-a";
    await call("add", { title: "card", connections: [{ kind: "text", text: "keep" }] });
    harness.info.chatId = "chat-b";
    let { board, text } = await call("update", { ids: [1], linkThisChat: true });
    assert.match(text, /^Linked to this chat:\n#1 card/);
    assert.deepEqual(chats(byId(board, 1)), ["chat-a", "chat-b"]);
    ({ board } = await call("update", { ids: [1], linkThisChat: true }));
    assert.deepEqual(chats(byId(board, 1)), ["chat-a", "chat-b"]);
    ({ board } = await call("update", { ids: [1], addConnections: [{ kind: "chat", chatId: "chat-a" }] }));
    assert.deepEqual(chats(byId(board, 1)), ["chat-a", "chat-b"]);
    harness.info.chatId = "chat-a";
    ({ board } = await call("update", { ids: [1], linkThisChat: false }));
    assert.deepEqual(chats(byId(board, 1)), ["chat-b"]);
    assert.deepEqual(byId(board, 1).connections[0], { kind: "text", text: "keep" });
    delete harness.info.chatId;
    await assert.rejects(call("update", { ids: [1], linkThisChat: true }), /no id to link/);
  });
});
