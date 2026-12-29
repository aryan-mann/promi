import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openPrivateSqliteDatabase, vacuumPrivateSqliteBackup } from "@promi/runtime/node";
import {
  AUTOMATION_MANUAL_TRIGGER_MIGRATION_SQL,
  AUTOMATION_ORIGINS_SQL,
  AUTOMATION_TABLES_SQL,
  CHAT_DISPLAY_MODE_COLUMN_SQL,
  CHAT_EMOJI_COLUMNS_SQL,
  CHAT_RESOURCES_SQL,
  CHAT_SNOOZE_SET_BY_COLUMN_SQL,
  DEFERRED_WAIT_COMPLETIONS_SQL,
  DEFERRED_WAIT_INTERVAL_COLUMN_SQL,
  DEFERRED_WAIT_TITLE_COLUMN_SQL,
  DEFERRED_WAITS_SQL,
  FORK_COUNTERS_SQL,
  MERGE_AUTOMATION_SYSTEM_PROMPTS_SQL,
  NOTIFICATION_REVIEW_EVENTS_SQL,
  PROJECT_TABLES_SQL,
  RETIRE_WEBHOOK_AUTOMATIONS_SQL,
  REVIEW_TABLES_SQL,
  SUBTHREADS_SQL,
  UNREAD_REPLIES_SQL,
} from "./schema-sql.js";

const DATABASE_VERSION = 31;
/** Schema version of the profile database this Promi writes; older ones are upgraded on open. */
export const PROMI_DATABASE_VERSION = DATABASE_VERSION;

export function openDatabase(file: string): DatabaseSync {
  const database = openPrivateSqliteDatabase(file);
  try {
    database.exec("PRAGMA foreign_keys = ON");
    database.exec("PRAGMA journal_mode = WAL");
    database.exec("PRAGMA synchronous = FULL");
    return database;
  } catch (error) { database.close(); throw error; }
}

/** A consistent private copy of the database before migrating it from `version`. */
export function createMigrationBackup(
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
    `promi-v${String(version)}-before-v${String(DATABASE_VERSION)}-${timestamp}-${randomUUID()}.sqlite`,
  );
  vacuumPrivateSqliteBackup(database, backupFile);
  const backup = openPrivateSqliteDatabase(backupFile, { readOnly: true });
  try {
    const check = backup.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;
    const copied = backup.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    if (check?.quick_check !== "ok" || copied?.user_version !== version) {
      throw new Error(`The pre-migration backup ${backupFile} of ${databaseFile} failed verification; nothing was migrated`);
    }
  } finally {
    backup.close();
  }
  return backupFile;
}

export function ensureDatabaseSchema(database: DatabaseSync, beforeMigration: (version: number) => void = () => {}): void {
  const row = database.prepare("PRAGMA user_version").get() as
    | { user_version: number }
    | undefined;
  const version = row?.user_version ?? 0;
  if (version < 0 || version > DATABASE_VERSION) {
    throw new Error(
      `Unsupported Promi database version ${version}; expected at most ${DATABASE_VERSION}`,
    );
  }
  if (version === DATABASE_VERSION) {
    // Repair profiles that reached this version before notification reviews were bundled.
    database.exec(NOTIFICATION_REVIEW_EVENTS_SQL);
    return;
  }
  if (version >= 1) {
    beforeMigration(version);
    const legacyColumns = version === 1
      ? `
        ALTER TABLE tags ADD COLUMN description TEXT NOT NULL DEFAULT '';
        ALTER TABLE chats ADD COLUMN user_managed_title INTEGER NOT NULL DEFAULT 0
          CHECK (user_managed_title IN (0, 1));`
      : version === 2
        ? `
          ALTER TABLE chats ADD COLUMN user_managed_title INTEGER NOT NULL DEFAULT 0
            CHECK (user_managed_title IN (0, 1));`
        : "";
    const messageCountColumn = version < 4
      ? `ALTER TABLE chats ADD COLUMN message_count INTEGER NOT NULL DEFAULT 0
          CHECK (message_count >= 0);`
      : "";
    const temporaryColumn = version < 5
      ? `ALTER TABLE chats ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0
          CHECK (temporary IN (0, 1));`
      : "";
    const automationsTables = version < 6 ? AUTOMATION_TABLES_SQL : "";
    const automationSystemPromptColumn = version >= 6 && version < 7
      ? "ALTER TABLE automations ADD COLUMN system_prompt TEXT NOT NULL DEFAULT '';"
      : "";
    const reviewTables = version < 8 ? REVIEW_TABLES_SQL : "";
    const automationManualTriggerMigration = version >= 6 && version < 9
      ? AUTOMATION_MANUAL_TRIGGER_MIGRATION_SQL
      : "";
    // Earlier steps create the column for v6 and for pre-v6 databases without an automations table.
    const automationSystemPromptAfterEarlierSteps = automationColumnExists(database, "system_prompt") ||
      (version >= 6 && version < 7) || (version < 6 && !automationsTableExists(database));
    database.exec(`
      BEGIN IMMEDIATE;
      ${legacyColumns}
      ${messageCountColumn}
      ${temporaryColumn}
      ${version < 10 ? "ALTER TABLE chats ADD COLUMN parent_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL;" : ""}
      ${automationsTables}
      ${automationSystemPromptColumn}
      ${reviewTables}
      ${automationManualTriggerMigration}
      ${version < 11 ? "ALTER TABLE automations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);" : ""}
      ${version < 11 ? AUTOMATION_ORIGINS_SQL : ""}
      ${version < 12 ? `
        ALTER TABLE chats ADD COLUMN last_notification_at INTEGER;
        ${version >= 6 ? `
          ALTER TABLE automations ADD COLUMN model_provider TEXT;
          ALTER TABLE automations ADD COLUMN model_id TEXT;
          ALTER TABLE automations ADD COLUMN thinking_level TEXT;
        ` : ""}
      ` : ""}
      ${version < 13 ? DEFERRED_WAITS_SQL : ""}
      ${version < 14 ? FORK_COUNTERS_SQL : ""}
      ${version < 15 && !chatColumnExists(database, "emoji") ? CHAT_EMOJI_COLUMNS_SQL : ""}
      ${version >= 6 && version < 16 && (version < 9 || !automationColumnExists(database, "input_schema"))
        ? "ALTER TABLE automations ADD COLUMN input_schema TEXT;" : ""}
      ${version < 17 ? `${!chatColumnExists(database, "cwd") ? "ALTER TABLE chats ADD COLUMN cwd TEXT;" : ""}
        ${PROJECT_TABLES_SQL}` : ""}
      ${version === 17 ? "ALTER TABLE projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1));" : ""}
      ${version >= 17 && version < 19 && !projectThreadColumnExists(database, "previous_cwd") ? "ALTER TABLE project_threads ADD COLUMN previous_cwd TEXT;" : ""}
      ${version >= 17 && version < 19 && !projectThreadColumnExists(database, "added_grant") ? "ALTER TABLE project_threads ADD COLUMN added_grant INTEGER NOT NULL DEFAULT 1 CHECK (added_grant IN (0, 1));" : ""}
      ${version < 20 && !chatColumnExists(database, "snoozed_till")
        ? "ALTER TABLE chats ADD COLUMN snoozed_till INTEGER;"
        : ""}
      ${NOTIFICATION_REVIEW_EVENTS_SQL}
      ${version < 22 && !chatColumnExists(database, "pinned")
        ? "ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));"
        : ""}
      ${version >= 17 && version < 23 && !projectColumnExists(database, "position")
        ? "ALTER TABLE projects ADD COLUMN position INTEGER CHECK (position IS NULL OR position >= 0);"
        : ""}
      ${version >= 17 && version < 24 && !projectColumnExists(database, "snoozed_till")
        ? "ALTER TABLE projects ADD COLUMN snoozed_till INTEGER;"
        : ""}
      ${version < 25 && !chatColumnExists(database, "display_mode") ? CHAT_DISPLAY_MODE_COLUMN_SQL : ""}
      ${version < 26 && !chatColumnExists(database, "snooze_set_by") ? CHAT_SNOOZE_SET_BY_COLUMN_SQL : ""}
      ${version < 26 && !deferredWaitColumnExists(database, "interval_ms") ? DEFERRED_WAIT_INTERVAL_COLUMN_SQL : ""}
      ${version < 27 && !deferredWaitColumnExists(database, "title") ? DEFERRED_WAIT_TITLE_COLUMN_SQL : ""}
      ${version < 28 ? RETIRE_WEBHOOK_AUTOMATIONS_SQL : ""}
      ${version < 29 ? CHAT_RESOURCES_SQL : ""}
      ${version < 30 && automationSystemPromptAfterEarlierSteps ? MERGE_AUTOMATION_SYSTEM_PROMPTS_SQL : ""}
      ${version < 31 && !deferredWaitColumnExists(database, "poll_json") ? "ALTER TABLE deferred_waits ADD COLUMN poll_json TEXT;" : ""}
      ${version < 31 && !deferredWaitColumnExists(database, "completion_id") ? "ALTER TABLE deferred_waits ADD COLUMN completion_id TEXT;" : ""}
      ${DEFERRED_WAIT_COMPLETIONS_SQL}
      PRAGMA user_version = ${DATABASE_VERSION};
      COMMIT;
    `);
    return;
  }

  database.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE app_metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;
    CREATE TABLE chats (
      id TEXT PRIMARY KEY,
      session_file TEXT NOT NULL,
      title TEXT NOT NULL,
      user_managed_title INTEGER NOT NULL DEFAULT 0
        CHECK (user_managed_title IN (0, 1)),
      kind TEXT NOT NULL CHECK (kind IN ('chat', 'profile')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_message_at INTEGER NOT NULL,
      message_count INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
      last_completed_at INTEGER,
      last_notification_at INTEGER,
      last_viewed_at INTEGER,
      import_source TEXT,
      model_ref TEXT,
      archived INTEGER NOT NULL CHECK (archived IN (0, 1)),
      pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
      snoozed_till INTEGER,
      temporary INTEGER NOT NULL DEFAULT 0 CHECK (temporary IN (0, 1)),
      parent_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL
    ) STRICT;
    ${CHAT_EMOJI_COLUMNS_SQL}
    ${CHAT_DISPLAY_MODE_COLUMN_SQL}
    ${CHAT_SNOOZE_SET_BY_COLUMN_SQL}
    ALTER TABLE chats ADD COLUMN cwd TEXT;
    ${PROJECT_TABLES_SQL}
    ${NOTIFICATION_REVIEW_EVENTS_SQL}
    CREATE INDEX chats_last_message_at_idx ON chats(last_message_at DESC);
    CREATE INDEX chats_archived_idx ON chats(archived);
    CREATE TABLE chat_infos (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (chat_id, position)
    ) STRICT;
    CREATE TABLE tags (
      id TEXT PRIMARY KEY,
      position INTEGER NOT NULL UNIQUE,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL
    ) STRICT;
    CREATE TABLE chat_tags (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      PRIMARY KEY (chat_id, tag_id),
      UNIQUE (chat_id, position)
    ) STRICT;
    CREATE TABLE chat_trusted_directories (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      path TEXT NOT NULL,
      access TEXT NOT NULL CHECK (access IN ('read', 'read-write')),
      PRIMARY KEY (chat_id, position),
      UNIQUE (chat_id, path)
    ) STRICT;
    ${AUTOMATION_TABLES_SQL}
    ALTER TABLE automations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);
    ${AUTOMATION_ORIGINS_SQL}
    ${REVIEW_TABLES_SQL}
    ${DEFERRED_WAITS_SQL}
    ${DEFERRED_WAIT_INTERVAL_COLUMN_SQL}
    ${DEFERRED_WAIT_TITLE_COLUMN_SQL}
    ALTER TABLE deferred_waits ADD COLUMN poll_json TEXT;
    ALTER TABLE deferred_waits ADD COLUMN completion_id TEXT;
    ${DEFERRED_WAIT_COMPLETIONS_SQL}
    ${FORK_COUNTERS_SQL}
    ${CHAT_RESOURCES_SQL}
    ALTER TABLE automations DROP COLUMN system_prompt;
    PRAGMA user_version = ${DATABASE_VERSION};
    COMMIT;
  `);
}

function projectColumnExists(database: DatabaseSync, column: string): boolean {
  return (database.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>)
    .some((row) => row.name === column);
}

function projectThreadColumnExists(database: DatabaseSync, column: string): boolean {
  return (database.prepare("PRAGMA table_info(project_threads)").all() as Array<{ name: string }>)
    .some((row) => row.name === column);
}

function automationsTableExists(database: DatabaseSync): boolean {
  return database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'automations'").get() !== undefined;
}

function automationColumnExists(database: DatabaseSync, column: string): boolean {
  return (database.prepare("PRAGMA table_info(automations)").all() as Array<{ name: string }>)
    .some((row) => row.name === column);
}

function deferredWaitColumnExists(database: DatabaseSync, column: string): boolean {
  return (database.prepare("PRAGMA table_info(deferred_waits)").all() as Array<{ name: string }>)
    .some((row) => row.name === column);
}

function chatColumnExists(database: DatabaseSync, column: string): boolean {
  return (database.prepare("PRAGMA table_info(chats)").all() as Array<{ name: string }>)
    .some((row) => row.name === column);
}

export function installSubthreads(database: DatabaseSync): void {
  // Additive and idempotent like unread replies; chat writes maintain it.
  database.exec(SUBTHREADS_SQL);
}

export function installAuxiliaryTables(database: DatabaseSync): void {
  database.exec(`CREATE TABLE IF NOT EXISTS queued_messages (
        chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
        document TEXT NOT NULL
      )`);
  // Receipts store no plugin arguments or authority to retry. Removing a chat cascades its receipts.
  database.exec(`CREATE TABLE IF NOT EXISTS chat_change_receipts (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        row_identity TEXT NOT NULL,
        label TEXT NOT NULL,
        title TEXT,
        content TEXT
      )`);
  // Only the supervisor can settle a rebuild. Older journals contain ordinary changes only.
  if (!database.prepare("SELECT 1 FROM pragma_table_info('chat_change_receipts') WHERE name = 'rebuild_job_id'").get()) {
    database.exec("ALTER TABLE chat_change_receipts ADD COLUMN rebuild_job_id TEXT");
  }
  // Additive and idempotent, so it needs no schema version and older builds simply ignore it.
  database.exec(UNREAD_REPLIES_SQL);
  database.exec(`CREATE TABLE IF NOT EXISTS chat_surfaces (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    page TEXT NOT NULL,
    reference TEXT NOT NULL,
    source TEXT NOT NULL,
    target_label TEXT NOT NULL,
    UNIQUE (provider, page, reference)
  ) STRICT`);
  database.exec(`CREATE TABLE IF NOT EXISTS worker_archive_receipts (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    coordinator_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role_epoch TEXT NOT NULL
  ) STRICT`);
  database.exec(`CREATE TABLE IF NOT EXISTS chat_visibility (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    visibility TEXT NOT NULL CHECK (visibility IN ('foreground', 'background')),
    set_by TEXT NOT NULL CHECK (set_by IN ('user', 'model'))
  ) STRICT`);
}

export function readDataVersion(database: DatabaseSync): number {
  const row = database.prepare("PRAGMA data_version").get() as
    | { data_version: number }
    | undefined;
  return row?.data_version ?? 0;
}
