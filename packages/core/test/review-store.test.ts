import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { ReviewStore } from "../src/features/review/store.js";

const REVISION = "a".repeat(64);

describe("ReviewStore", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function setup(onDiagnostic?: (message: string) => void) {
    const root = mkdtempSync(join(tmpdir(), "promi-review-store-"));
    roots.push(root);
    const databaseFile = join(root, "state", "reviews.sqlite");
    const backupDirectory = join(root, "backups", "reviews");
    return {
      databaseFile,
      backupDirectory,
      store: new ReviewStore(databaseFile, onDiagnostic, backupDirectory),
    };
  }

  it("stores repository-and-branch scoped discussions with user replies", () => {
    const { databaseFile, store } = setup();
    const created = store.create("chat-1", {
      repoPath: "/work/example",
      branch: "feature/reviews",
      filePath: "src/index.ts",
      side: "new",
      lineStart: 12,
      lineEnd: 12,
      quote: "return value;",
      body: "Should this handle an empty value?",
      snapshotRevision: REVISION,
    });

    expect(created.sessionId).toBe("chat-1");
    expect(created.branch).toBe("feature/reviews");
    expect(created.messages).toMatchObject([
      { authorKind: "user", authorLabel: "You", body: "Should this handle an empty value?" },
    ]);

    const replied = store.reply(created.id, { body: "A follow-up question" });
    expect(replied?.messages.map((message) => message.body)).toEqual([
      "Should this handle an empty value?",
      "A follow-up question",
    ]);
    expect(store.list("/work/example", "another-branch")).toEqual([]);

    store.close();
    const reloaded = new ReviewStore(databaseFile);
    expect(reloaded.list("/work/example", "feature/reviews")).toHaveLength(1);
    reloaded.close();
  });

  it("uses rollback journaling so an external inspector cannot strand WAL sidecars", () => {
    const { databaseFile, store } = setup();
    store.create("chat-1", {
      repoPath: "/work/example",
      branch: "feature/reviews",
      filePath: "src/index.ts",
      side: "new",
      lineStart: 12,
      lineEnd: 12,
      quote: "return value;",
      body: "Could you take a look?",
      snapshotRevision: REVISION,
    });

    expect(existsSync(`${databaseFile}-wal`)).toBe(false);
    expect(existsSync(`${databaseFile}-shm`)).toBe(false);
    const inspector = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { DatabaseSync } from "node:sqlite";
         const db = new DatabaseSync(process.argv[1]);
         db.prepare("PRAGMA user_version").get();
         db.prepare("PRAGMA table_info(review_threads)").all();
         db.close();`,
        databaseFile,
      ],
      { encoding: "utf8" },
    );
    expect(inspector.status).toBe(0);
    // Supported Node22 reports this exact diagnostic for node:sqlite. Keep it
    // visible and reject any other stderr; journaling/data assertions remain strict.
    const sqliteWarning = `(node:${inspector.pid}) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n(Use \`node --trace-warnings ...\` to show where the warning was created)\n`;
    expect(["", sqliteWarning]).toContain(inspector.stderr);
    expect(existsSync(`${databaseFile}-wal`)).toBe(false);
    expect(existsSync(`${databaseFile}-shm`)).toBe(false);

    expect(store.list("/work/example", "feature/reviews")).toHaveLength(1);
    expect(store.create("chat-1", {
      repoPath: "/work/example",
      branch: "feature/reviews",
      filePath: "src/second.ts",
      side: "new",
      lineStart: 1,
      lineEnd: 1,
      quote: "second",
      body: "Second discussion",
      snapshotRevision: REVISION,
    })).toBeDefined();
    store.close();

    const inspected = new DatabaseSync(databaseFile, { readOnly: true });
    expect(inspected.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(inspected.prepare("SELECT count(*) AS count FROM review_threads").get()).toEqual({
      count: 2,
    });
    inspected.close();
  });

  it("reflects assistant replies written directly through SQLite", () => {
    const { databaseFile, store } = setup();
    const created = store.create("chat-1", {
      repoPath: "/work/example",
      branch: "feature/reviews",
      filePath: "src/index.ts",
      side: "new",
      lineStart: 12,
      lineEnd: 12,
      quote: "return value;",
      body: "Could you take a look?",
      snapshotRevision: REVISION,
    });
    const external = new DatabaseSync(databaseFile, { timeout: 5_000 });
    external.exec("PRAGMA foreign_keys = ON");
    const now = Date.now() + 1;
    external.prepare(`
      INSERT INTO review_messages (
        id, thread_id, author_kind, author_label, model_provider, model_id,
        body, created_at, updated_at
      ) VALUES (?, ?, 'assistant', 'Promi', 'anthropic', 'claude', ?, ?, ?)
    `).run(randomUUID(), created.id, "Yes — I would add a guard here.", now, now);
    external.close();

    expect(store.get(created.id)?.messages.at(-1)).toMatchObject({
      authorKind: "assistant",
      authorLabel: "Promi",
      modelProvider: "anthropic",
      modelId: "claude",
      body: "Yes — I would add a guard here.",
    });
    store.close();
  });

  it("creates a unique set that maps one send to its selected draft discussions", () => {
    const { databaseFile, store } = setup();
    const first = store.create("chat-1", {
      repoPath: "/work/example",
      branch: "feature/reviews",
      filePath: "src/one.ts",
      side: "new",
      lineStart: 1,
      lineEnd: 1,
      quote: "one",
      body: "First comment",
      snapshotRevision: REVISION,
    });
    const second = store.create("chat-1", {
      repoPath: "/work/example",
      branch: "feature/reviews",
      filePath: "src/two.ts",
      side: "new",
      lineStart: 2,
      lineEnd: 2,
      quote: "two",
      body: "Second comment",
      snapshotRevision: REVISION,
    });

    const set = store.createSet(
      "chat-1",
      "/work/example",
      "feature/reviews",
      [second.id, first.id],
      "/profile/state/reviews.sqlite",
    );
    expect(set).toMatchObject({
      databasePath: "/profile/state/reviews.sqlite",
      threadIds: [second.id, first.id],
    });
    const external = new DatabaseSync(databaseFile, { readOnly: true });
    expect(external.prepare(`
      SELECT thread_id FROM review_set_threads WHERE set_id = ? ORDER BY position
    `).all(set.id)).toEqual([{ thread_id: second.id }, { thread_id: first.id }]);
    external.close();
    expect(() => store.createSet(
      "chat-1",
      "/work/example",
      "feature/reviews",
      [first.id, first.id],
      "/profile/state/reviews.sqlite",
    )).toThrow(/unique discussions/);
    expect(store.deleteSet(set.id)).toBe(true);
    store.close();
  });

  it("upgrades a version-one review database only after creating a private backup", () => {
    const { backupDirectory, databaseFile, store } = setup();
    store.close();
    const legacy = new DatabaseSync(databaseFile);
    legacy.exec(`
      DROP TABLE review_set_threads;
      DROP TABLE review_sets;
      PRAGMA user_version = 1;
    `);
    legacy.close();

    const upgraded = new ReviewStore(databaseFile, undefined, backupDirectory);
    upgraded.close();
    const backups = readdirSync(backupDirectory);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^reviews-v1-before-v2-.*\.sqlite$/);
    const backup = new DatabaseSync(join(backupDirectory, backups[0] as string), {
      readOnly: true,
    });
    expect(backup.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    expect(backup.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    backup.close();
    const inspected = new DatabaseSync(databaseFile, { readOnly: true });
    expect(inspected.prepare("PRAGMA user_version").get()).toEqual({ user_version: 2 });
    expect(inspected.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN ('review_sets', 'review_set_threads')
      ORDER BY name
    `).all()).toEqual([
      { name: "review_set_threads" },
      { name: "review_sets" },
    ]);
    inspected.close();
  });

  it("accepts a complete assistant-authored thread written in one external transaction", () => {
    const { databaseFile, store } = setup();
    const external = new DatabaseSync(databaseFile, { timeout: 5_000 });
    external.exec("PRAGMA foreign_keys = ON; BEGIN IMMEDIATE");
    const scopeId = randomUUID();
    const threadId = randomUUID();
    const now = Date.now();
    try {
      external.prepare(`
        INSERT INTO review_scopes (id, repo_path, branch, created_at, updated_at)
        VALUES (?, '/work/example', 'feature/reviews', ?, ?)
      `).run(scopeId, now, now);
      external.prepare(`
        INSERT INTO review_threads (
          id, scope_id, session_id, file_path, side, line_start, line_end, quote,
          status, snapshot_revision, created_at, updated_at
        ) VALUES (?, ?, NULL, 'src/index.ts', 'new', 8, 8, 'return value;', 'draft', ?, ?, ?)
      `).run(threadId, scopeId, REVISION, now, now);
      external.prepare(`
        INSERT INTO review_messages (
          id, thread_id, author_kind, author_label, model_provider, model_id,
          body, created_at, updated_at
        ) VALUES (?, ?, 'assistant', 'Promi', NULL, NULL, 'This needs a null guard.', ?, ?)
      `).run(randomUUID(), threadId, now, now);
      external.exec("COMMIT");
    } catch (error) {
      external.exec("ROLLBACK");
      throw error;
    } finally {
      external.close();
    }

    expect(store.list("/work/example", "feature/reviews")).toMatchObject([{
      id: threadId,
      sessionId: null,
      messages: [{ authorKind: "assistant", body: "This needs a null guard." }],
    }]);
    store.close();
  });

  it("updates resolution state and deletes a complete discussion", () => {
    const { store } = setup();
    const created = store.create("chat-1", {
      repoPath: "/work/example",
      branch: "feature/reviews",
      filePath: "src/index.ts",
      side: "old",
      lineStart: 3,
      lineEnd: 4,
      quote: "old code",
      body: "This can be removed.",
      snapshotRevision: REVISION,
    });

    expect(store.updateStatuses([created.id], "resolved")[0]?.status).toBe("resolved");
    expect(store.delete(created.id)).toBe(true);
    expect(store.get(created.id)).toBeUndefined();
    store.close();
  });

  it("fails closed when integrity checking a malformed database", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-review-store-"));
    roots.push(root);
    const databaseFile = join(root, "reviews.sqlite");
    writeFileSync(databaseFile, "not a sqlite database", { mode: 0o600, flag: "wx" });

    expect(() => new ReviewStore(databaseFile)).toThrow(
      /Could not verify review database integrity.*refusing to modify it/,
    );
    expect(existsSync(`${databaseFile}-wal`)).toBe(false);
    expect(existsSync(`${databaseFile}-shm`)).toBe(false);
  });

  it("rejects newer schema versions without modifying them", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-review-store-"));
    roots.push(root);
    const databaseFile = join(root, "reviews.sqlite");
    writeFileSync(databaseFile, "", { mode: 0o600, flag: "wx" });
    const external = new DatabaseSync(databaseFile);
    external.exec("PRAGMA user_version = 99");
    external.close();

    expect(() => new ReviewStore(databaseFile)).toThrow(
      /Unsupported review database version 99/,
    );
    const readOnly = new DatabaseSync(databaseFile, { readOnly: true });
    expect(readOnly.prepare("PRAGMA user_version").get()).toEqual({ user_version: 99 });
    readOnly.close();
  });

  it("skips malformed externally-written discussions without hiding valid ones", () => {
    const diagnostics: string[] = [];
    const { databaseFile, store } = setup((message) => diagnostics.push(message));
    const valid = store.create("chat-1", {
      repoPath: "/work/example",
      branch: "feature/reviews",
      filePath: "src/index.ts",
      side: "new",
      lineStart: 1,
      lineEnd: 1,
      quote: "line",
      body: "Valid discussion",
      snapshotRevision: REVISION,
    });
    const external = new DatabaseSync(databaseFile, { timeout: 5_000 });
    const scope = external.prepare(`
      SELECT scope_id FROM review_threads WHERE id = ?
    `).get(valid.id) as { scope_id: string };
    const now = Date.now();
    external.prepare(`
      INSERT INTO review_threads (
        id, scope_id, session_id, file_path, side, line_start, line_end, quote,
        status, snapshot_revision, created_at, updated_at
      ) VALUES ('not-a-uuid', ?, NULL, 'src/bad.ts', 'new', 1, 1, '', 'draft', ?, ?, ?)
    `).run(scope.scope_id, REVISION, now, now);
    external.prepare(`
      INSERT INTO review_messages (
        id, thread_id, author_kind, author_label, model_provider, model_id,
        body, created_at, updated_at
      ) VALUES (?, 'not-a-uuid', 'assistant', 'Promi', NULL, NULL, 'Malformed owner', ?, ?)
    `).run(randomUUID(), now, now);
    external.close();

    expect(store.list("/work/example", "feature/reviews").map((thread) => thread.id)).toEqual([
      valid.id,
    ]);
    expect(diagnostics).toContain(
      "Skipped review discussion not-a-uuid because it has no valid messages",
    );
    store.close();
  });
});
