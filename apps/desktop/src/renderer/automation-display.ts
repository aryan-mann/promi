import type { Automation, AutomationRun } from "@promi/protocol";

import { describeCron } from "./automation-form.js";

export type AutomationFilter = "all" | "enabled" | "paused";

export function filterAutomations(
  automations: readonly Automation[],
  search: string,
  filter: AutomationFilter,
): Automation[] {
  const query = search.trim().toLocaleLowerCase();
  return automations.filter((automation) =>
    (filter === "all" || automation.enabled === (filter === "enabled")) &&
    (!query || `${automation.name} ${automation.prompt}`.toLocaleLowerCase().includes(query)),
  );
}

export function latestAutomationRuns(runs: readonly AutomationRun[]): Map<string, AutomationRun> {
  const latest = new Map<string, AutomationRun>();
  for (const run of runs) {
    const previous = latest.get(run.automationId);
    if (!previous || run.triggeredAt > previous.triggeredAt) latest.set(run.automationId, run);
  }
  return latest;
}

export function automationTriggerLabel(automation: Automation): string {
  switch (automation.trigger.kind) {
    case "schedule": return describeCron(automation.trigger.cron);
    case "manual": return "Manual";
  }
}

export function automationTime(timestamp: number, timezone?: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: timezone,
  }).format(timestamp);
}

export function automationNextRunLabel(automation: Automation): string {
  if (!automation.enabled) return "Paused";
  switch (automation.trigger.kind) {
    case "schedule": return automation.nextRunAt === undefined
      ? "Not scheduled yet"
      : `${automationTime(automation.nextRunAt, automation.trigger.timezone)} · ${automation.trigger.timezone}`;
    case "manual": return "Run when needed";
  }
}

export const automationRunLabels: Record<AutomationRun["status"], string> = {
  queued: "Queued", running: "Running", completed: "Completed", failed: "Failed",
};

export const automationRunTriggerLabels: Record<AutomationRun["triggerKind"], string> = {
  manual: "Manual", schedule: "Scheduled", webhook: "Webhook",
};

export function automationRunDuration(run: AutomationRun): string {
  if (run.status === "running") return "In progress";
  if (run.startedAt === undefined || run.completedAt === undefined) return "—";
  const seconds = Math.max(0, Math.round((run.completedAt - run.startedAt) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
