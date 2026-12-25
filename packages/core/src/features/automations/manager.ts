import { Cron } from "croner";

import {
  automationCreateSchema,
  automationUpdateSchema,
  type Automation,
  type AutomationCreate,
  type AutomationRun,
  type AutomationUpdate,
  type CoreAutomationState,
} from "@promi/protocol";

import { AutomationConflictError, AutomationStore, type StoredAutomation } from "./store.js";
import { validateManualInputArguments, validateManualInputSchema } from "./input.js";

export interface AutomationExecution {
  readonly automation: Automation;
  readonly run: AutomationRun;
  readonly inputArguments?: Record<string, unknown>;
  readonly parentChatId?: string;
}

export interface AutomationRunner {
  execute(execution: AutomationExecution): Promise<void>;
}

type Calendar = Extract<Automation["trigger"], { kind: "schedule" }>;
type Job = { cron: string; timezone: string; timer: Cron };

function calendar(automation: StoredAutomation): Calendar | undefined {
  return automation.enabled && automation.trigger.kind === "schedule" ? automation.trigger : undefined;
}

// Calendar schedules have no conversation until a tick is accepted. Unlike
// durable returns, they must not catch up after downtime or a maintenance pause.
function createCron(trigger: Calendar, live?: { id: string; tick(): void }): Cron {
  return new Cron(trigger.cron, {
    timezone: trigger.timezone,
    ...(live ? { name: `promi-automation:${live.id}`, unref: true } : { paused: true }),
  }, live?.tick);
}

function matches(job: Job, trigger: Calendar) {
  return job.cron === trigger.cron && job.timezone === trigger.timezone;
}

function nextRun(automation: StoredAutomation, job?: Job): Date | null {
  const trigger = calendar(automation);
  if (!trigger) return null;
  if (job && matches(job, trigger)) return job.timer.nextRun();
  const preview = createCron(trigger);
  try { return preview.nextRun(); }
  finally { preview.stop(); }
}

export class AutomationManager {
  private readonly listeners = new Set<() => void>();
  private readonly jobs = new Map<string, Job>();
  private readonly executions = new Set<Promise<void>>();
  private started = false;
  private recovered = false;

  constructor(
    private readonly store: AutomationStore,
    private readonly runner: AutomationRunner,
    private readonly lifecycle?: import("../../core/lifecycle/gate.js").LifecycleGate,
  ) {}

  /** Mark queued/running runs from a previous process as failed immediately on startup,
   * before scheduling resumes, so interrupted automations never resurrect. */
  failInterruptedRuns(): void {
    if (this.recovered) return;
    this.store.failInterruptedRuns();
    this.recovered = true;
    this.publish();
  }

  start(): void {
    if (this.started) return;
    // Stop only disarms future ticks; accepted executions keep their leases.
    // Recover once per store owner, not when rearming this same manager.
    if (!this.recovered) {
      this.store.failInterruptedRuns();
      this.recovered = true;
    }
    this.started = true;
    for (const automation of this.store.list()) this.schedule(automation);
    this.publish();
  }

  snapshot(): CoreAutomationState {
    return {
      automations: this.store.list().map((automation) => this.publicAutomation(automation)),
      runs: this.store.listRuns(),
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  create(input: AutomationCreate): Automation {
    const parsed = automationCreateSchema.parse(input);
    validateTrigger(parsed.trigger);
    validateManualInputSchema(parsed.inputSchema, parsed.trigger);
    const automation = this.store.create(parsed);
    this.schedule(automation);
    this.publish();
    return this.publicAutomation(automation);
  }

  listPage(query: string, limit: number, offset: number): Automation[] {
    return this.store.listPage(query, limit, offset).map((automation) => this.publicAutomation(automation));
  }

  get(id: string): Automation | undefined {
    const stored = this.store.get(id);
    return stored ? this.publicAutomation(stored) : undefined;
  }

  history(id: string, limit = 20, offset = 0): AutomationRun[] {
    return this.store.history(id, limit, offset);
  }

  isRunChat(id: string): boolean {
    return this.store.isRunChat(id);
  }

  runChatProvenance(sessionId: string): {
    runId: string;
    automation: { id: string; name: string };
  } | undefined {
    const run = this.store.getRunBySession(sessionId);
    if (!run) return undefined;
    const automation = this.get(run.automationId);
    if (!automation) return undefined;
    return {
      runId: run.id,
      automation: { id: automation.id, name: automation.name },
    };
  }

  update(id: string, input: AutomationUpdate, expectedRevision: number): Automation | undefined {
    const parsed = automationUpdateSchema.parse(input);
    if (parsed.trigger) validateTrigger(parsed.trigger);
    const current = this.store.get(id);
    if (current && current.revision !== expectedRevision) throw new AutomationConflictError();
    if (current) validateManualInputSchema(
      parsed.inputSchema === null || (parsed.inputSchema === undefined && parsed.trigger?.kind !== undefined && parsed.trigger.kind !== "manual")
        ? undefined
        : parsed.inputSchema ?? current.inputSchema,
      parsed.trigger ?? current.trigger,
    );
    const automation = this.store.update(id, parsed, expectedRevision);
    if (!automation) return undefined;
    this.schedule(automation);
    this.publish();
    return this.publicAutomation(automation);
  }

  delete(id: string, expectedRevision: number): boolean {
    const deleted = this.store.delete(id, expectedRevision);
    if (!deleted) return false;
    this.unschedule(id);
    this.publish();
    return true;
  }

  runNow(
    id: string,
    expectedRevision: number,
    inputArguments?: Record<string, unknown>,
    parentChatId?: string,
  ): AutomationRun | undefined {
    const automation = this.store.get(id);
    if (!automation) return undefined;
    if (automation.revision !== expectedRevision) throw new AutomationConflictError();
    validateManualInputArguments(automation, inputArguments);
    return this.trigger(automation, "manual", parentChatId, inputArguments);
  }

  stop(): void {
    this.started = false;
    for (const id of this.jobs.keys()) this.unschedule(id);
  }

  async close(): Promise<void> {
    this.stop();
    await Promise.allSettled([...this.executions]);
    this.listeners.clear();
    this.store.close();
  }

  private trigger(
    stored: StoredAutomation,
    triggerKind: "manual" | "schedule",
    parentChatId?: string,
    inputArguments?: Record<string, unknown>,
  ): AutomationRun {
    // Manual denial occurs before run creation. Cron skips, never replays missed ticks.
    const lease = this.lifecycle?.enter();
    try {
      const run = this.store.createRun(stored.id, triggerKind, Date.now(), stored.revision);
      this.publish();
      const execute = () => this.execute({
        automation: this.publicAutomation(stored),
        run,
        ...(inputArguments === undefined ? {} : { inputArguments }),
        ...(parentChatId ? { parentChatId } : {}),
      });
      const execution = lease ? lease.run(execute).finally(() => lease.release()) : execute();
      this.executions.add(execution);
      void execution.then(
        () => this.executions.delete(execution),
        () => {
          this.executions.delete(execution);
          // Ordinary runner errors settle as failed. A storage/claim error
          // cannot safely be retried or converted to a second outcome.
          console.error(`[promi] Automation run ${run.id} could not be claimed or settled. Inspect its history before retrying.`);
        },
      );
      return run;
    } catch (error) { lease?.release(); throw error; }
  }

  private async execute(execution: AutomationExecution): Promise<void> {
    const run = this.store.updateRun(execution.run.id, { status: "running", startedAt: Date.now() });
    if (!run) {
      if (this.store.getRun(execution.run.id)) throw new Error("Automation run claim rejected");
      return; // Definition and history deleted before execution.
    }
    this.publish();
    let outcome: { status: "completed" } | { status: "failed"; error: string };
    try {
      await this.runner.execute({ ...execution, run });
      outcome = { status: "completed" };
    } catch (error) {
      outcome = { status: "failed", error: error instanceof Error ? error.message : String(error) };
    }
    // A persistence failure is not a second execution outcome.
    if (this.store.updateRun(run.id, { ...outcome, completedAt: Date.now() })) this.publish();
    else if (this.store.getRun(run.id)) throw new Error("Automation run settlement rejected");
  }

  private unschedule(id: string): void {
    this.jobs.get(id)?.timer.stop();
    this.jobs.delete(id);
  }

  private schedule(automation: StoredAutomation): void {
    const { id } = automation;
    this.unschedule(id);
    const trigger = calendar(automation);
    if (!this.started || !trigger) return;
    const timer = createCron(trigger, { id, tick: () => {
      const job = this.jobs.get(id);
      if (!job || job.timer !== timer || this.lifecycle?.accepting === false) return;
      const current = this.store.get(id);
      if (!current) return this.unschedule(id);
      const active = calendar(current);
      // Another writer can change the calendar. Its new prompt may be used
      // on the same calendar, never on a tick belonging to the old calendar.
      if (!active || !matches(job, active)) return this.schedule(current);
      this.trigger(current, "schedule");
    } });
    this.jobs.set(id, { cron: trigger.cron, timezone: trigger.timezone, timer });
  }

  private publicAutomation(automation: StoredAutomation): Automation {
    const next = nextRun(automation, this.jobs.get(automation.id));
    return {
      id: automation.id,
      revision: automation.revision,
      name: automation.name,
      enabled: automation.enabled,
      trigger: automation.trigger,
      prompt: automation.prompt,
      runVisibility: automation.runVisibility,
      ...(automation.inputSchema ? { inputSchema: automation.inputSchema } : {}),
      ...(automation.model ? { model: automation.model } : {}),
      ...(automation.thinkingLevel ? { thinkingLevel: automation.thinkingLevel } : {}),
      createdAt: automation.createdAt,
      updatedAt: automation.updatedAt,
      ...(next ? { nextRunAt: next.getTime() } : {}),
      ...(automation.lastRunAt === undefined ? {} : { lastRunAt: automation.lastRunAt }),
    };
  }

  private publish(): void {
    for (const listener of this.listeners) {
      try { listener(); }
      catch { /* Presentation listeners cannot affect durable execution. */ }
    }
  }
}

export function validateTrigger(trigger: Automation["trigger"]): void {
  if (trigger.kind !== "schedule") return;
  // Croner can defer timezone use; reject invalid zones before asking for approval or saving.
  new Intl.DateTimeFormat("en", { timeZone: trigger.timezone });
  createCron(trigger).stop();
}
