// Ownership lets a user's snooze outlast a model's request to change it.
export const CHAT_SNOOZE_SET_BY_COLUMN_SQL = `
  ALTER TABLE chats ADD COLUMN snooze_set_by TEXT CHECK (snooze_set_by IS NULL OR snooze_set_by IN ('user', 'model'));
`;

// A repeating deferred wait keeps its ID and returns every interval_ms until cancelled.
export const DEFERRED_WAIT_INTERVAL_COLUMN_SQL = `
  ALTER TABLE deferred_waits ADD COLUMN interval_ms INTEGER CHECK (interval_ms IS NULL OR interval_ms > 0);
`;

// Presentation metadata only; existing reminders keep their complete model context.
export const DEFERRED_WAIT_TITLE_COLUMN_SQL = `
  ALTER TABLE deferred_waits ADD COLUMN title TEXT CHECK (title IS NULL OR length(title) BETWEEN 1 AND 120);
`;

// Webhook triggers were removed; keep those definitions as paused manual automations.
export const RETIRE_WEBHOOK_AUTOMATIONS_SQL = `
  UPDATE automations SET trigger_kind = 'manual', enabled = 0, revision = revision + 1
  WHERE trigger_kind = 'webhook';
`;

// Automations have one visible prompt; former system prompts lead it so no saved instruction is lost.
export const MERGE_AUTOMATION_SYSTEM_PROMPTS_SQL = `
  UPDATE automations
  SET prompt = trim(system_prompt) || char(10) || char(10) || prompt, revision = revision + 1
  WHERE trim(system_prompt) <> '';
  ALTER TABLE automations DROP COLUMN system_prompt;
`;

// Live links for a chat's current work, replaced as a whole list by the chat_resources tool.
export const CHAT_RESOURCES_SQL = `
  CREATE TABLE IF NOT EXISTS chat_resources (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    uri TEXT NOT NULL,
    PRIMARY KEY (chat_id, position),
    UNIQUE (chat_id, uri)
  ) STRICT;
`;

export const CHAT_DISPLAY_MODE_COLUMN_SQL = `
  ALTER TABLE chats ADD COLUMN display_mode TEXT CHECK (display_mode IS NULL OR display_mode IN ('default', 'simple'));
`;

// A user-set null is a deliberate removal, so ownership is stored even when no emoji is shown.
export const CHAT_EMOJI_COLUMNS_SQL = `
  ALTER TABLE chats ADD COLUMN emoji TEXT CHECK (emoji IS NULL OR length(emoji) BETWEEN 1 AND 32);
  ALTER TABLE chats ADD COLUMN emoji_set_by TEXT
    CHECK (emoji_set_by IS NULL OR emoji_set_by IN ('user', 'model'));
`;

export const PROJECT_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    directory TEXT NOT NULL,
    coordinator_chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    position INTEGER CHECK (position IS NULL OR position >= 0),
    snoozed_till INTEGER,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS project_threads (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    goal TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    previous_cwd TEXT,
    added_grant INTEGER NOT NULL DEFAULT 1 CHECK (added_grant IN (0, 1)),
    PRIMARY KEY (project_id, chat_id),
    UNIQUE (project_id, name)
  ) STRICT;
`;

export const NOTIFICATION_REVIEW_EVENTS_SQL = `
  CREATE TABLE IF NOT EXISTS notification_review_events (
    id TEXT PRIMARY KEY,
    destination_chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    source_chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    urgent INTEGER NOT NULL CHECK (urgent IN (0, 1)),
    wake_eligible INTEGER NOT NULL CHECK (wake_eligible IN (0, 1)),
    wake_depth INTEGER NOT NULL CHECK (wake_depth >= 0),
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('staged', 'pending', 'running', 'handled')),
    handled_at INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS notification_review_events_destination_idx
    ON notification_review_events(destination_chat_id, status, created_at);
`;

export const FORK_COUNTERS_SQL = `;
  CREATE TABLE IF NOT EXISTS chat_fork_counters (
    parent_chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    next_number INTEGER NOT NULL CHECK (next_number > 0)
  ) STRICT;
`;

// Historical product schedules remain readable by offline migration tools. Live schedules use Pi.
export const DEFERRED_WAIT_COMPLETIONS_SQL = `
  CREATE TABLE IF NOT EXISTS deferred_wait_completions (
    id TEXT PRIMARY KEY,
    wait_id TEXT NOT NULL REFERENCES deferred_waits(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    payload TEXT NOT NULL,
    accepted_at INTEGER
  ) STRICT;
`;

export const DEFERRED_WAITS_SQL = `
  CREATE TABLE IF NOT EXISTS deferred_waits (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    due_at INTEGER NOT NULL,
    reminder TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'delivering', 'delivered', 'cancelled', 'failed')),
    created_at INTEGER NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    delivered_at INTEGER,
    cancelled_at INTEGER,
    last_error TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS deferred_waits_due_idx ON deferred_waits(status, due_at);
  CREATE INDEX IF NOT EXISTS deferred_waits_session_idx ON deferred_waits(session_id, status);
`;

export const REVIEW_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS review_comments (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    repo_path TEXT NOT NULL,
    file_path TEXT NOT NULL,
    side TEXT NOT NULL CHECK (side IN ('old', 'new')),
    line_start INTEGER NOT NULL CHECK (line_start > 0),
    line_end INTEGER NOT NULL CHECK (line_end >= line_start),
    quote TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'resolved')),
    snapshot_revision TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS review_comments_workspace_idx
    ON review_comments(session_id, repo_path, created_at);
`;

// Provenance must survive definition/run-history deletion. It is not a definition FK.
export const AUTOMATION_ORIGINS_SQL = `
  CREATE TABLE automation_chat_origins (session_id TEXT PRIMARY KEY) STRICT;
  INSERT INTO automation_chat_origins SELECT session_id FROM automation_runs;
`;

export const AUTOMATION_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS automations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'webhook', 'manual')),
    schedule_cron TEXT,
    schedule_timezone TEXT,
    system_prompt TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    input_schema TEXT,
    run_visibility TEXT NOT NULL CHECK (run_visibility IN ('listed', 'hidden')),
    model_provider TEXT,
    model_id TEXT,
    thinking_level TEXT CHECK (thinking_level IN ('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
    webhook_token TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (
      (trigger_kind = 'schedule' AND schedule_cron IS NOT NULL AND schedule_timezone IS NOT NULL) OR
      (trigger_kind IN ('webhook', 'manual') AND schedule_cron IS NULL AND schedule_timezone IS NULL)
    )
  ) STRICT;
  CREATE INDEX IF NOT EXISTS automations_updated_at_idx ON automations(updated_at DESC);
  CREATE TABLE IF NOT EXISTS automation_runs (
    id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL UNIQUE,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('manual', 'schedule', 'webhook')),
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    triggered_at INTEGER NOT NULL,
    started_at INTEGER,
    completed_at INTEGER,
    error TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS automation_runs_automation_idx
    ON automation_runs(automation_id, triggered_at DESC);
  CREATE INDEX IF NOT EXISTS automation_runs_status_idx ON automation_runs(status);
`;

export const AUTOMATION_MANUAL_TRIGGER_MIGRATION_SQL = `
  DROP INDEX IF EXISTS automations_updated_at_idx;
  DROP INDEX IF EXISTS automation_runs_automation_idx;
  DROP INDEX IF EXISTS automation_runs_status_idx;
  ALTER TABLE automation_runs RENAME TO automation_runs_legacy;
  ALTER TABLE automations RENAME TO automations_legacy;
  CREATE TABLE automations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'webhook', 'manual')),
    schedule_cron TEXT,
    schedule_timezone TEXT,
    system_prompt TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    run_visibility TEXT NOT NULL CHECK (run_visibility IN ('listed', 'hidden')),
    webhook_token TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (
      (trigger_kind = 'schedule' AND schedule_cron IS NOT NULL AND schedule_timezone IS NOT NULL) OR
      (trigger_kind IN ('webhook', 'manual') AND schedule_cron IS NULL AND schedule_timezone IS NULL)
    )
  ) STRICT;
  CREATE TABLE automation_runs (
    id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL UNIQUE,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('manual', 'schedule', 'webhook')),
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    triggered_at INTEGER NOT NULL,
    started_at INTEGER,
    completed_at INTEGER,
    error TEXT
  ) STRICT;
  INSERT INTO automations (
    id, name, enabled, trigger_kind, schedule_cron, schedule_timezone, system_prompt,
    prompt, run_visibility, webhook_token, created_at, updated_at
  )
  SELECT
    id, name, enabled, trigger_kind, schedule_cron, schedule_timezone, system_prompt,
    prompt, run_visibility, webhook_token, created_at, updated_at
  FROM automations_legacy;
  INSERT INTO automation_runs (
    id, automation_id, session_id, trigger_kind, status, triggered_at, started_at,
    completed_at, error
  )
  SELECT
    id, automation_id, session_id, trigger_kind, status, triggered_at, started_at,
    completed_at, error
  FROM automation_runs_legacy;
  DROP TABLE automation_runs_legacy;
  DROP TABLE automations_legacy;
  CREATE INDEX automations_updated_at_idx ON automations(updated_at DESC);
  CREATE INDEX automation_runs_automation_idx
    ON automation_runs(automation_id, triggered_at DESC);
  CREATE INDEX automation_runs_status_idx ON automation_runs(status);
`;

/**
 * One row per chat that nests under its parent chat. Additive and idempotent like unread replies,
 * so it needs no schema version; a build without it shows these chats as ordinary chats.
 */
export const SUBTHREADS_SQL = `CREATE TABLE IF NOT EXISTS chat_subthreads (
  chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  relation TEXT NOT NULL CHECK (relation IN ('subthread', 'fork')),
  archived_by_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL
) STRICT`;

/** One row per chat with unread replies; no row means none. */
export const UNREAD_REPLIES_SQL = `CREATE TABLE IF NOT EXISTS chat_unread_replies (
  chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  count INTEGER NOT NULL CHECK (count > 0),
  first_unread_at INTEGER NOT NULL
) STRICT`;
