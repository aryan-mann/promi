import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openPrivateSqliteDatabase, vacuumPrivateSqliteBackup } from "@promi/runtime/node";

import {
  reviewCommentCreateSchema,
  reviewCommentSchema,
  reviewCommentStatusSchema,
  reviewCommentUpdateSchema,
  reviewMessageCreateSchema,
  reviewMessageSchema,
  reviewSetSchema,
  type ReviewComment,
  type ReviewCommentCreate,
  type ReviewCommentStatus,
  type ReviewCommentUpdate,
  type ReviewMessageCreate,
  type ReviewSet,
} from "@promi/protocol";

const DATABASE_VERSION = 2;

interface ReviewThreadRow {
  id: string;
  session_id: string | null;
  repo_path: string;
  branch: string;
  file_path: string;
  side: string;
  line_start: number;
  line_end: number;
  quote: string;
  status: string;
  snapshot_revision: string;
  created_at: number;
  updated_at: number;
}

interface ReviewMessageRow {
  id: string;
  thread_id: string;
  author_kind: string;
  author_label: string | null;
  model_provider: string | null;
  model_id: string | null;
  body: string;
  created_at: number;
  updated_at: number;
}

/**
 * Review-only SQLite state intentionally shared with model-controlled filesystem tools.
 *
 * Unlike the primary product database, this file contains no credentials, chats, configuration,
 * or other host-private state. External writers must follow the schema contract documented in
 * promi://features/reviews.md; reads tolerate an invalid externally-written row by skipping it.
 */
export class ReviewStore {
  private readonly database: DatabaseSync;
  private readonly diagnosedRows = new Set<string>();

  constructor(
    databaseFile: string,
    private readonly onDiagnostic: (message: string) => void = (message) => {
      process.stderr.write(`${new Date().toISOString()} ${message}\n`);
    },
    backupDirectory?: string,
  ) {
    this.database = openPrivateSqliteDatabase(databaseFile);
    try {
      this.database.exec("PRAGMA foreign_keys = ON");
      this.database.exec("PRAGMA busy_timeout = 5000");
      assertDatabaseIntegrity(this.database, databaseFile);
      ensureSchema(this.database, (version) => {
        if (!backupDirectory) {
          throw new Error(
            `Review database migration from version ${String(version)} requires a private backup directory`,
          );
        }
        createMigrationBackup(this.database, databaseFile, backupDirectory, version);
      });
      const journal = this.database.prepare("PRAGMA journal_mode = DELETE").get() as
        | { journal_mode: string }
        | undefined;
      if (journal?.journal_mode !== "delete") {
        throw new Error(
          `Could not put review database ${databaseFile} into rollback-journal mode`,
        );
      }
      this.database.exec("PRAGMA synchronous = FULL");
      assertForeignKeys(this.database, databaseFile);
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  list(repoPath: string, branch: string): ReviewComment[] {
    const rows = this.database.prepare(`${THREAD_SELECT}
      WHERE scopes.repo_path = ? AND scopes.branch = ?
      ORDER BY threads.created_at, threads.id
    `).all(repoPath, branch) as unknown as ReviewThreadRow[];
    return rows.flatMap((row) => {
      const parsed = this.parseThread(row);
      return parsed ? [parsed] : [];
    });
  }

  create(sessionId: string, input: ReviewCommentCreate): ReviewComment {
    const create = reviewCommentCreateSchema.parse(input);
    const now = Date.now();
    const scopeId = randomUUID();
    const threadId = randomUUID();
    const messageId = randomUUID();
    this.transaction(() => {
      this.database.prepare(`
        INSERT INTO review_scopes (id, repo_path, branch, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(repo_path, branch) DO UPDATE
        SET updated_at = MAX(review_scopes.updated_at, excluded.updated_at)
      `).run(scopeId, create.repoPath, create.branch, now, now);
      const scope = this.database.prepare(`
        SELECT id FROM review_scopes WHERE repo_path = ? AND branch = ?
      `).get(create.repoPath, create.branch) as { id: string } | undefined;
      if (!scope) throw new Error("Could not create review scope");
      this.database.prepare(`
        INSERT INTO review_threads (
          id, scope_id, session_id, file_path, side, line_start, line_end, quote,
          status, snapshot_revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)
      `).run(
        threadId,
        scope.id,
        sessionId,
        create.filePath,
        create.side,
        create.lineStart,
        create.lineEnd,
        create.quote,
        create.snapshotRevision,
        now,
        now,
      );
      this.database.prepare(`
        INSERT INTO review_messages (
          id, thread_id, author_kind, author_label, model_provider, model_id,
          body, created_at, updated_at
        ) VALUES (?, ?, 'user', 'You', NULL, NULL, ?, ?, ?)
      `).run(messageId, threadId, create.body, now, now);
    });
    const created = this.get(threadId);
    if (!created) throw new Error("Could not read the saved review discussion");
    return created;
  }

  reply(threadId: string, input: ReviewMessageCreate): ReviewComment | undefined {
    const create = reviewMessageCreateSchema.parse(input);
    if (!this.threadExists(threadId)) return undefined;
    const now = Date.now();
    this.database.prepare(`
      INSERT INTO review_messages (
        id, thread_id, author_kind, author_label, model_provider, model_id,
        body, created_at, updated_at
      ) VALUES (?, ?, 'user', 'You', NULL, NULL, ?, ?, ?)
    `).run(randomUUID(), threadId, create.body, now, now);
    return this.get(threadId);
  }

  update(threadId: string, input: ReviewCommentUpdate): ReviewComment | undefined {
    const update = reviewCommentUpdateSchema.parse(input);
    if (!this.threadExists(threadId)) return undefined;
    const now = Date.now();
    this.transaction(() => {
      if (update.status !== undefined) {
        const status = reviewCommentStatusSchema.parse(update.status);
        this.database.prepare(`
          UPDATE review_threads SET status = ?, updated_at = ? WHERE id = ?
        `).run(status, now, threadId);
      }
      if (update.body !== undefined) {
        this.database.prepare(`
          UPDATE review_messages SET body = ?, updated_at = ?
          WHERE id = (
            SELECT id FROM review_messages WHERE thread_id = ?
            ORDER BY created_at, id LIMIT 1
          )
        `).run(update.body, now, threadId);
      }
    });
    return this.get(threadId);
  }

  createSet(
    sessionId: string,
    repoPath: string,
    branch: string,
    ids: readonly string[],
    databasePath: string,
  ): ReviewSet {
    if (ids.length === 0 || new Set(ids).size !== ids.length) {
      throw new Error("A review set requires unique discussions");
    }
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.database.prepare(`
      SELECT threads.id, threads.status
      FROM review_threads AS threads
      JOIN review_scopes AS scopes ON scopes.id = threads.scope_id
      WHERE scopes.repo_path = ? AND scopes.branch = ?
        AND threads.id IN (${placeholders})
    `).all(repoPath, branch, ...ids) as unknown as Array<{ id: string; status: string }>;
    if (rows.length !== ids.length || rows.some((row) => row.status !== "draft")) {
      throw new Error("Some selected review discussions are missing or are no longer drafts");
    }
    const id = randomUUID();
    const createdAt = Date.now();
    this.transaction(() => {
      const scope = this.database.prepare(`
        SELECT id FROM review_scopes WHERE repo_path = ? AND branch = ?
      `).get(repoPath, branch) as { id: string } | undefined;
      if (!scope) throw new Error("Review scope not found");
      this.database.prepare(`
        INSERT INTO review_sets (id, scope_id, session_id, created_at) VALUES (?, ?, ?, ?)
      `).run(id, scope.id, sessionId, createdAt);
      const insert = this.database.prepare(`
        INSERT INTO review_set_threads (set_id, thread_id, position) VALUES (?, ?, ?)
      `);
      ids.forEach((threadId, position) => insert.run(id, threadId, position));
    });
    return reviewSetSchema.parse({
      id,
      databasePath,
      threadIds: [...ids],
      createdAt,
    });
  }

  deleteSet(id: string): boolean {
    return this.database.prepare("DELETE FROM review_sets WHERE id = ?").run(id).changes > 0;
  }

  updateStatuses(ids: readonly string[], status: ReviewCommentStatus): ReviewComment[] {
    const nextStatus = reviewCommentStatusSchema.parse(status);
    const now = Date.now();
    this.transaction(() => {
      const update = this.database.prepare(`
        UPDATE review_threads SET status = ?, updated_at = ? WHERE id = ?
      `);
      for (const id of ids) update.run(nextStatus, now, id);
    });
    return ids.flatMap((id) => {
      const thread = this.get(id);
      return thread ? [thread] : [];
    });
  }

  delete(threadId: string): boolean {
    return this.database.prepare("DELETE FROM review_threads WHERE id = ?").run(threadId).changes > 0;
  }

  get(threadId: string): ReviewComment | undefined {
    const row = this.database.prepare(`${THREAD_SELECT} WHERE threads.id = ?`).get(
      threadId,
    ) as ReviewThreadRow | undefined;
    return row ? this.parseThread(row) : undefined;
  }

  close(): void {
    this.database.close();
  }

  private threadExists(threadId: string): boolean {
    return this.database.prepare("SELECT 1 FROM review_threads WHERE id = ?").get(threadId) !== undefined;
  }

  private parseThread(row: ReviewThreadRow): ReviewComment | undefined {
    const messageRows = this.database.prepare(`
      SELECT id, thread_id, author_kind, author_label, model_provider, model_id,
             body, created_at, updated_at
      FROM review_messages WHERE thread_id = ? ORDER BY created_at, id
    `).all(row.id) as unknown as ReviewMessageRow[];
    const messages = messageRows.flatMap((messageRow) => {
      const parsed = reviewMessageSchema.safeParse({
        id: messageRow.id,
        threadId: messageRow.thread_id,
        authorKind: messageRow.author_kind,
        authorLabel: messageRow.author_label,
        modelProvider: messageRow.model_provider,
        modelId: messageRow.model_id,
        body: messageRow.body,
        createdAt: messageRow.created_at,
        updatedAt: messageRow.updated_at,
      });
      if (parsed.success) return [parsed.data];
      this.diagnose(`message:${messageRow.id}`, `Skipped invalid review message ${messageRow.id}`);
      return [];
    });
    if (messages.length === 0) {
      this.diagnose(
        `empty-thread:${row.id}`,
        `Skipped review discussion ${row.id} because it has no valid messages`,
      );
      return undefined;
    }
    const parsed = reviewCommentSchema.safeParse({
      id: row.id,
      sessionId: row.session_id,
      repoPath: row.repo_path,
      branch: row.branch,
      filePath: row.file_path,
      side: row.side,
      lineStart: row.line_start,
      lineEnd: row.line_end,
      quote: row.quote,
      body: messages[0]?.body,
      messages,
      status: row.status,
      snapshotRevision: row.snapshot_revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
    if (parsed.success) return parsed.data;
    this.diagnose(`thread:${row.id}`, `Skipped invalid review discussion ${row.id}`);
    return undefined;
  }

  private diagnose(key: string, message: string): void {
    if (this.diagnosedRows.has(key)) return;
    this.diagnosedRows.add(key);
    this.onDiagnostic(message);
  }

  private transaction(run: () => void): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      run();
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}

const THREAD_SELECT = `
  SELECT threads.id, threads.session_id, scopes.repo_path, scopes.branch,
         threads.file_path, threads.side, threads.line_start, threads.line_end,
         threads.quote, threads.status, threads.snapshot_revision,
         threads.created_at, threads.updated_at
  FROM review_threads AS threads
  JOIN review_scopes AS scopes ON scopes.id = threads.scope_id
`;

const REVIEW_SET_TABLES_SQL = `
  CREATE TABLE review_sets (
    id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL REFERENCES review_scopes(id) ON DELETE CASCADE,
    session_id TEXT,
    created_at INTEGER NOT NULL CHECK (created_at >= 0)
  ) STRICT;
  CREATE INDEX review_sets_scope_idx ON review_sets(scope_id, created_at, id);
  CREATE TABLE review_set_threads (
    set_id TEXT NOT NULL REFERENCES review_sets(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES review_threads(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    PRIMARY KEY (set_id, position),
    UNIQUE (set_id, thread_id)
  ) STRICT;
`;

function assertDatabaseIntegrity(database: DatabaseSync, databaseFile: string): void {
  let results: Array<{ quick_check: string }>;
  try {
    results = database.prepare("PRAGMA quick_check").all() as unknown as Array<{
      quick_check: string;
    }>;
  } catch (error) {
    throw new Error(
      `Could not verify review database integrity for ${databaseFile}; refusing to modify it`,
      { cause: error },
    );
  }
  if (results.length === 1 && results[0]?.quick_check === "ok") return;
  throw new Error(
    `Review database integrity check failed for ${databaseFile}; refusing to modify it`,
  );
}

function assertForeignKeys(database: DatabaseSync, databaseFile: string): void {
  const violations = database.prepare("PRAGMA foreign_key_check").all();
  if (violations.length === 0) return;
  throw new Error(
    `Review database ${databaseFile} has ${String(violations.length)} foreign-key violation(s); refusing to start`,
  );
}

function createMigrationBackup(
  database: DatabaseSync,
  databaseFile: string,
  backupDirectory: string,
  version: number,
): string {
  mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  // Existing backup directories must already be private; never chmod an unchecked path.
  const timestamp = new Date().toISOString().replaceAll(/[^0-9TZ]/g, "");
  const backupFile = join(
    backupDirectory,
    `reviews-v${String(version)}-before-v${String(DATABASE_VERSION)}-${timestamp}-${randomUUID()}.sqlite`,
  );
  vacuumPrivateSqliteBackup(database, backupFile);
  const backup = openPrivateSqliteDatabase(backupFile, { readOnly: true });
  try {
    assertDatabaseIntegrity(
      backup,
      `${backupFile} (pre-migration backup of ${databaseFile})`,
    );
  } finally {
    backup.close();
  }
  return backupFile;
}

function ensureSchema(
  database: DatabaseSync,
  beforeMigration: (version: number) => void,
): void {
  const row = database.prepare("PRAGMA user_version").get() as
    | { user_version: number }
    | undefined;
  const version = row?.user_version ?? 0;
  if (version < 0 || version > DATABASE_VERSION) {
    throw new Error(
      `Unsupported review database version ${String(version)}; expected at most ${String(DATABASE_VERSION)}`,
    );
  }
  if (version === DATABASE_VERSION) return;
  if (version === 1) {
    beforeMigration(version);
    database.exec(`
      BEGIN IMMEDIATE;
      ${REVIEW_SET_TABLES_SQL}
      PRAGMA user_version = ${DATABASE_VERSION};
      COMMIT;
    `);
    return;
  }
  database.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE review_scopes (
      id TEXT PRIMARY KEY,
      repo_path TEXT NOT NULL,
      branch TEXT NOT NULL,
      created_at INTEGER NOT NULL CHECK (created_at >= 0),
      updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
      UNIQUE (repo_path, branch)
    ) STRICT;
    CREATE TABLE review_threads (
      id TEXT PRIMARY KEY,
      scope_id TEXT NOT NULL REFERENCES review_scopes(id) ON DELETE CASCADE,
      session_id TEXT,
      file_path TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('old', 'new')),
      line_start INTEGER NOT NULL CHECK (line_start > 0),
      line_end INTEGER NOT NULL CHECK (line_end >= line_start),
      quote TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'resolved')),
      snapshot_revision TEXT NOT NULL CHECK (
        length(snapshot_revision) = 64 AND snapshot_revision NOT GLOB '*[^0-9a-f]*'
      ),
      created_at INTEGER NOT NULL CHECK (created_at >= 0),
      updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
    ) STRICT;
    CREATE INDEX review_threads_scope_idx
      ON review_threads(scope_id, status, file_path, created_at);
    CREATE TABLE review_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES review_threads(id) ON DELETE CASCADE,
      author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'assistant')),
      author_label TEXT,
      model_provider TEXT,
      model_id TEXT,
      body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 10000),
      created_at INTEGER NOT NULL CHECK (created_at >= 0),
      updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
      CHECK (author_kind = 'assistant' OR (model_provider IS NULL AND model_id IS NULL))
    ) STRICT;
    CREATE INDEX review_messages_thread_idx
      ON review_messages(thread_id, created_at, id);
    CREATE TRIGGER review_messages_insert_touch_thread
    AFTER INSERT ON review_messages BEGIN
      UPDATE review_threads
      SET updated_at = MAX(updated_at, NEW.updated_at)
      WHERE id = NEW.thread_id;
    END;
    CREATE TRIGGER review_messages_update_touch_thread
    AFTER UPDATE ON review_messages BEGIN
      UPDATE review_threads
      SET updated_at = MAX(updated_at, NEW.updated_at)
      WHERE id = NEW.thread_id;
    END;
    ${REVIEW_SET_TABLES_SQL}
    PRAGMA user_version = ${DATABASE_VERSION};
    COMMIT;
  `);
}
