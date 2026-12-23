import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";

const operation = z.enum(["activate", "rollback", "restore", "remove", "prepare", "settings", "reload"]);
const stage = z.enum(["request", "admission", "copy-check", "idle-window", "publication-proof", "selection", "plugin-load", "restore-selection", "resource-refresh", "rebind", "report"]);
const reason = z.enum(["operation-failed", "candidate-rejected", "idle-window-expired", "admission-busy", "mutation-in-progress", "receipt-not-delivered", "interrupted", "reconcile-failed", "disk-full", "filesystem-access"]);
const blocker = z.enum(["admitted-work", "native-submissions", "permission-check", "scheduled-check", "native-task", "shutdown", "other"]);
const eventSchema = z.object({
  attempt: z.uuid(), at: z.number().int().nonnegative(), operation,
  plugin: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u).optional(),
  copy: z.string().regex(/^[a-f0-9]{16,64}$/u).optional(),
  stage, outcome: z.enum(["queued", "entered", "saved", "deferred", "succeeded", "failed", "interrupted", "reported"]),
  reason: reason.optional(), blockers: z.array(blocker).max(7).optional(),
}).strict();
type Event = z.infer<typeof eventSchema>;
export type PluginOperation = Pick<Event, "operation" | "plugin" | "copy">;
type Stage = Event["stage"];
type Reason = NonNullable<Event["reason"]>;
type Blocker = z.infer<typeof blocker>;

const CAP = 256;
const LOOKUP_LIMIT = 48;
export class PluginDiagnosticJournal {
  constructor(private readonly db: DatabaseSync) {}

  static install(db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS plugin_operation_diagnostics (
      seq INTEGER PRIMARY KEY, attempt TEXT NOT NULL, plugin TEXT, event TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS cap_plugin_operation_diagnostics
      AFTER INSERT ON plugin_operation_diagnostics BEGIN
        DELETE FROM plugin_operation_diagnostics WHERE seq <= (
          SELECT seq FROM plugin_operation_diagnostics ORDER BY seq DESC LIMIT 1 OFFSET ${CAP}
        );
      END;`);
  }

  append(input: Event) {
    // Validate before storing, and validate again before returning anything to a model.
    const event = eventSchema.safeParse(input);
    if (!event.success) return;
    this.db.prepare("INSERT INTO plugin_operation_diagnostics (attempt,plugin,event) VALUES (?,?,?)")
      .run(input.attempt, input.plugin ?? null, JSON.stringify(event.data));
  }

  recent(filters: { plugin?: string; attempt?: string } = {}): Event[] {
    return this.db.prepare(`SELECT event FROM plugin_operation_diagnostics WHERE
      (? IS NULL OR plugin = ?) AND (? IS NULL OR attempt = ?) ORDER BY seq DESC LIMIT ${LOOKUP_LIMIT}`)
      .all(filters.plugin ?? null, filters.plugin ?? null, filters.attempt ?? null, filters.attempt ?? null).flatMap(row => {
        if (typeof row.event !== "string" || row.event.length > 1024) return [];
        try { const event = eventSchema.safeParse(JSON.parse(row.event)); return event.success ? [event.data] : []; }
        catch { return []; }
      });
  }
}

type Writer = Pick<PluginDiagnosticJournal, "append">;
const current = new AsyncLocalStorage<PluginOperationTrace>();

export class PluginOperationTrace {
  private failed = false;
  constructor(private readonly writer: Writer, private readonly detail: PluginOperation,
    readonly attempt: string = randomUUID(), private stage: Stage = "request") {}
  run<T>(work: () => T): T { return current.run(this, work); }
  enter(next: Stage) {
    if (this.stage === next) return;
    this.stage = next;
    this.mark("entered");
  }
  mark(outcome: Event["outcome"], reason?: Reason, blockers?: Blocker[]) {
    if (this.failed && (outcome === "succeeded" || reason === "operation-failed")) return;
    if (outcome === "failed") this.failed = true;
    try {
      const plugin = this.detail.plugin?.match(/^[a-z0-9][a-z0-9._-]{0,127}$/u)?.[0];
      const copy = this.detail.copy?.match(/^[a-f0-9]{16,64}$/u)?.[0];
      this.writer.append({ operation: this.detail.operation, ...(plugin ? { plugin } : {}), ...(copy ? { copy } : {}),
        at: Date.now(), attempt: this.attempt, stage: this.stage, outcome, ...(reason ? { reason } : {}), ...(blockers?.length ? { blockers } : {}) });
    } catch { /* Diagnostics are best-effort and never change publication or receipt behavior. */ }
  }
}

export function pluginStage(next: Stage) { current.getStore()?.enter(next); }
export function pluginFailure(code: Reason, blockers?: Blocker[]) { current.getStore()?.mark("failed", code, blockers); }
export function pluginProgress(outcome: "saved" | "deferred") { current.getStore()?.mark(outcome); }

export async function tracePluginOperation<T>(writer: Writer, detail: PluginOperation, work: () => Promise<T>): Promise<T> {
  if (current.getStore()) return work();
  const trace = new PluginOperationTrace(writer, detail);
  return trace.run(async () => {
    trace.mark("entered");
    try { const result = await work(); trace.mark("succeeded"); return result; }
    catch (err) { trace.mark("failed", pluginErrorReason(err)); throw err; }
  });
}

export function pluginErrorReason(error: unknown): Reason {
  try {
    if (error instanceof Error) {
      const code: unknown = Object.getOwnPropertyDescriptor(error, "code")?.value;
      if (code === "ENOSPC" || code === "EDQUOT") return "disk-full";
      if (code === "EACCES" || code === "EPERM") return "filesystem-access";
    }
  } catch { /* Even an opaque thrown object cannot stall receipt delivery. */ }
  return "operation-failed";
}

export function publicationBlocker(reason: string): Blocker {
  switch (reason) {
    case "product-admission-or-owned-background-callbacks": return "admitted-work";
    case "native-submissions-retained": return "native-submissions";
    case "native-permission-attempts":
    case "original-judge-or-caller-sources": return "permission-check";
    case "sleeping-schedule-receipt-not-current":
    case "until-original-source-or-disposal-still-active": return "scheduled-check";
    case "active-callback-unknown-task-or-nonmetadata-phase": return "native-task";
    case "native-close-in-progress": return "shutdown";
    default: return "other";
  }
}
