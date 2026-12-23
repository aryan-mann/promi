import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { openPrivateSqliteDatabase } from "@promi/runtime/node";

import {
  automationCreateSchema,
  automationRunSchema,
  automationSchema,
  automationUpdateSchema,
  type Automation,
  type AutomationCreate,
  type AutomationRun,
  type AutomationUpdate,
} from "@promi/protocol";

interface AutomationRow {
  id: string;
  revision: number;
  name: string;
  enabled: number;
  trigger_kind: string;
  schedule_cron: string | null;
  schedule_timezone: string | null;
  prompt: string;
  input_schema: string | null;
  run_visibility: string;
  model_provider: string | null;
  model_id: string | null;
  thinking_level: string | null;
  created_at: number;
  updated_at: number;
  last_run_at: number | null;
}

interface AutomationRunRow {
  id: string;
  automation_id: string;
  session_id: string;
  trigger_kind: string;
  status: string;
  triggered_at: number;
  started_at: number | null;
  completed_at: number | null;
  error: string | null;
}

export type StoredAutomation = Automation;
type RunTransition =
  | { status: "running"; startedAt: number }
  | { status: "completed"; completedAt: number }
  | { status: "failed"; completedAt: number; error: string };

export class AutomationStore {
  private readonly database: DatabaseSync;

  constructor(databaseFile: string) {
    this.database = openPrivateSqliteDatabase(databaseFile);
    this.database.exec("PRAGMA foreign_keys = ON");
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA synchronous = FULL");
  }

  list(): StoredAutomation[] {
    const rows = this.database
      .prepare(`${AUTOMATION_SELECT} ORDER BY a.updated_at DESC`)
      .all() as unknown as AutomationRow[];
    return rows.map(toAutomation);
  }

  listPage(query: string, limit: number, offset: number): StoredAutomation[] {
    const rows = this.database.prepare(`${AUTOMATION_SELECT}
      WHERE instr(lower(a.name), lower(?)) > 0
      ORDER BY a.updated_at DESC, a.id DESC LIMIT ? OFFSET ?
    `).all(query, bound(limit, 51), boundOffset(offset)) as unknown as AutomationRow[];
    return rows.map(toAutomation);
  }

  get(id: string): StoredAutomation | undefined {
    const row = this.database.prepare(`${AUTOMATION_SELECT} WHERE a.id = ?`).get(id) as
      | AutomationRow
      | undefined;
    return row ? toAutomation(row) : undefined;
  }

  create(input: AutomationCreate): StoredAutomation {
    const value = automationCreateSchema.parse(input);
    const now = Date.now();
    const id = randomUUID();
    // The retired webhook_token column is still NOT NULL UNIQUE; it no longer authorizes anything.
    const webhookToken = randomBytes(32).toString("base64url");
    this.write(() => {
      this.database.prepare(`
        INSERT INTO automations (
          id, name, enabled, trigger_kind, schedule_cron, schedule_timezone,
          prompt, input_schema, run_visibility, model_provider, model_id, thinking_level,
          webhook_token, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        value.name,
        value.enabled ? 1 : 0,
        value.trigger.kind,
        value.trigger.kind === "schedule" ? value.trigger.cron : null,
        value.trigger.kind === "schedule" ? value.trigger.timezone : null,
        value.prompt,
        value.inputSchema === undefined ? null : JSON.stringify(value.inputSchema),
        value.runVisibility,
        value.model.provider,
        value.model.id,
        value.thinkingLevel,
        webhookToken,
        now,
        now,
      );
    });
    const created = this.get(id);
    if (!created) throw new Error(`Could not persist automation ${id}`);
    return created;
  }

  update(id: string, input: AutomationUpdate, expectedRevision: number): StoredAutomation | undefined {
    const update = automationUpdateSchema.parse(input);
    const current = this.get(id);
    if (!current) return undefined;
    assertRevision(current.revision, expectedRevision);
    const trigger = update.trigger ?? current.trigger;
    const model = update.model ?? current.model;
    const thinkingLevel = update.thinkingLevel ?? current.thinkingLevel;
    const inputSchema = update.inputSchema === undefined
      ? trigger.kind === "manual" ? current.inputSchema : undefined
      : update.inputSchema ?? undefined;
    const next = automationSchema.parse({
      id: current.id,
      revision: current.revision + 1,
      name: update.name ?? current.name,
      enabled: update.enabled ?? current.enabled,
      trigger,
      prompt: update.prompt ?? current.prompt,
      ...(inputSchema === undefined ? {} : { inputSchema }),
      runVisibility: update.runVisibility ?? current.runVisibility,
      ...(model ? { model } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      createdAt: current.createdAt,
      updatedAt: Date.now(),
      ...(current.lastRunAt === undefined ? {} : { lastRunAt: current.lastRunAt }),
    });
    this.write(() => {
      const result = this.database.prepare(`
        UPDATE automations
        SET name = ?, enabled = ?, trigger_kind = ?, schedule_cron = ?,
          schedule_timezone = ?, prompt = ?, input_schema = ?, run_visibility = ?,
          model_provider = ?, model_id = ?, thinking_level = ?, updated_at = ?, revision = revision + 1
        WHERE id = ? AND revision = ?
      `).run(
        next.name,
        next.enabled ? 1 : 0,
        trigger.kind,
        trigger.kind === "schedule" ? trigger.cron : null,
        trigger.kind === "schedule" ? trigger.timezone : null,
        next.prompt,
        next.inputSchema === undefined ? null : JSON.stringify(next.inputSchema),
        next.runVisibility,
        next.model?.provider ?? null,
        next.model?.id ?? null,
        next.thinkingLevel ?? null,
        next.updatedAt,
        id,
        expectedRevision,
      );
      if (result.changes !== 1) throw new AutomationConflictError();
    });
    return this.get(id);
  }

  delete(id: string, expectedRevision: number): boolean {
    let deleted = false;
    this.write(() => {
      const current = this.get(id);
      if (!current) return;
      assertRevision(current.revision, expectedRevision);
      deleted = this.database.prepare("DELETE FROM automations WHERE id = ? AND revision = ?")
        .run(id, expectedRevision).changes > 0;
      if (!deleted) throw new AutomationConflictError();
    });
    return deleted;
  }

  isRunChat(sessionId: string): boolean {
    return this.database.prepare("SELECT 1 FROM automation_chat_origins WHERE session_id = ?")
      .get(sessionId) !== undefined;
  }

  history(automationId: string, limit = 20, offset = 0): AutomationRun[] {
    return (this.database.prepare(
      "SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY triggered_at DESC, id DESC LIMIT ? OFFSET ?",
    ).all(automationId, bound(limit, 100), boundOffset(offset)) as unknown as AutomationRunRow[]).map(toRun);
  }

  createRun(
    automationId: string,
    triggerKind: AutomationRun["triggerKind"],
    triggeredAt = Date.now(),
    expectedRevision?: number,
  ): AutomationRun {
    const run = automationRunSchema.parse({
      id: randomUUID(),
      automationId,
      sessionId: randomUUID(),
      triggerKind,
      status: "queued",
      triggeredAt,
    });
    this.write(() => {
      if (expectedRevision !== undefined) {
        const current = this.get(automationId);
        if (!current) throw new AutomationConflictError();
        assertRevision(current.revision, expectedRevision);
      }
      this.database.prepare("INSERT INTO automation_chat_origins (session_id) VALUES (?)").run(run.sessionId);
      this.database.prepare(`
        INSERT INTO automation_runs (
          id, automation_id, session_id, trigger_kind, status, triggered_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        run.id,
        run.automationId,
        run.sessionId,
        run.triggerKind,
        run.status,
        run.triggeredAt,
      );
    });
    return run;
  }

  /** A run is claimed once, then settled once. A late callback cannot
   * resurrect a run already failed by startup or execute a deleted run. */
  updateRun(id: string, change: RunTransition): AutomationRun | undefined {
    let updated: AutomationRun | undefined;
    this.write(() => {
      const starting = change.status === "running";
      const row = this.database.prepare(`
        UPDATE automation_runs
        SET status = ?, started_at = COALESCE(?, started_at),
          completed_at = ?, error = ?
        WHERE id = ? AND status = ?
        RETURNING *
      `).get(
        change.status,
        starting ? change.startedAt : null,
        starting ? null : change.completedAt,
        change.status === "failed" ? change.error.slice(0, 4000) : null,
        id,
        starting ? "queued" : "running",
      ) as AutomationRunRow | undefined;
      if (row) updated = toRun(row);
    });
    return updated;
  }

  getRun(id: string): AutomationRun | undefined {
    const row = this.database.prepare(
      "SELECT * FROM automation_runs WHERE id = ?",
    ).get(id) as AutomationRunRow | undefined;
    return row ? toRun(row) : undefined;
  }

  getRunBySession(sessionId: string): AutomationRun | undefined {
    const row = this.database.prepare(
      "SELECT * FROM automation_runs WHERE session_id = ?",
    ).get(sessionId) as AutomationRunRow | undefined;
    return row ? toRun(row) : undefined;
  }

  listRuns(limit = 200): AutomationRun[] {
    const bounded = Math.max(1, Math.min(500, Math.trunc(limit)));
    return (this.database.prepare(
      "SELECT * FROM automation_runs ORDER BY triggered_at DESC LIMIT ?",
    ).all(bounded) as unknown as AutomationRunRow[]).map(toRun);
  }

  failInterruptedRuns(now = Date.now()): number {
    let changed = 0;
    this.write(() => {
      changed = Number(this.database.prepare(`
        UPDATE automation_runs
        SET status = 'failed', completed_at = ?,
          error = 'Promi stopped before this automation run finished.'
        WHERE status IN ('queued', 'running')
      `).run(now).changes);
    });
    return changed;
  }

  close(): void {
    this.database.close();
  }

  private write(mutation: () => void): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      mutation();
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}

export class AutomationConflictError extends Error {
  constructor() {
    super("Automation changed since it was read or approved. Read it again and request a new confirmation.");
    this.name = "AutomationConflictError";
  }
}

function assertRevision(actual: number, expected: number): void {
  if (!Number.isSafeInteger(expected) || expected < 1 || actual !== expected) {
    throw new AutomationConflictError();
  }
}

function bound(value: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.min(maximum, Math.trunc(value))) : 20;
}

function boundOffset(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1_000_000, Math.trunc(value))) : 0;
}

const AUTOMATION_SELECT = `
  SELECT a.*,
    (SELECT MAX(r.triggered_at) FROM automation_runs r WHERE r.automation_id = a.id)
      AS last_run_at
  FROM automations a
`;

function toAutomation(row: AutomationRow): StoredAutomation {
  return automationSchema.parse({
    id: row.id,
    revision: row.revision,
    name: row.name,
    enabled: row.enabled === 1,
    trigger: row.trigger_kind === "schedule"
      ? {
          kind: "schedule",
          cron: row.schedule_cron,
          timezone: row.schedule_timezone,
        }
      : { kind: "manual" },
    prompt: row.prompt,
    ...(row.input_schema === null ? {} : { inputSchema: JSON.parse(row.input_schema) as unknown }),
    runVisibility: row.run_visibility,
    ...(row.model_provider && row.model_id
      ? { model: { provider: row.model_provider, id: row.model_id } }
      : {}),
    ...(row.thinking_level ? { thinkingLevel: row.thinking_level } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_run_at === null ? {} : { lastRunAt: row.last_run_at }),
  });
}

function toRun(row: AutomationRunRow): AutomationRun {
  return automationRunSchema.parse({
    id: row.id,
    automationId: row.automation_id,
    sessionId: row.session_id,
    triggerKind: row.trigger_kind,
    status: row.status,
    triggeredAt: row.triggered_at,
    ...(row.started_at === null ? {} : { startedAt: row.started_at }),
    ...(row.completed_at === null ? {} : { completedAt: row.completed_at }),
    ...(row.error === null ? {} : { error: row.error }),
  });
}
