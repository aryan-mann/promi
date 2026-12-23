import type { Automation, AutomationRun } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  automationNextRunLabel, automationRunDuration, filterAutomations, latestAutomationRuns,
} from "../automation-display.js";
import { automationInput, draftFor } from "../automation-form.js";
import { AutomationDetails } from "./AutomationDetails.js";
import { AutomationForm } from "./AutomationForm.js";
import { AutomationOverview } from "./AutomationOverview.js";

const automation: Automation = {
  id: "00000000-0000-4000-8000-000000000001", revision: 3,
  name: "Morning brief", enabled: true,
  trigger: { kind: "schedule", cron: "30 8 * * 1-5", timezone: "Asia/Kolkata" },
  prompt: "Review my calendar.", runVisibility: "hidden",
  model: { provider: "test", id: "test-model" }, thinkingLevel: "medium", createdAt: 1, updatedAt: 1,
};
const run: AutomationRun = {
  id: "00000000-0000-4000-8000-000000000002", automationId: automation.id,
  sessionId: "00000000-0000-4000-8000-000000000003", triggerKind: "schedule", status: "completed",
  triggeredAt: 1000, startedAt: 2000, completedAt: 50_000,
};
const noop = () => undefined;
function render(element: ReactElement): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try { return renderToStaticMarkup(createElement(QueryClientProvider, { client }, element)); }
  finally { client.clear(); }
}

describe("automation presentation", () => {
  it("filters status and searches actual names/prompts without mutating the source", () => {
    const paused = { ...automation, id: "paused", name: "Reading", enabled: false, prompt: "Collect links" };
    const source = [automation, paused];
    expect(filterAutomations(source, "  CALENDAR  ", "all")).toEqual([automation]);
    expect(filterAutomations(source, "", "paused")).toEqual([paused]);
    expect(filterAutomations(source, "Reading", "enabled")).toEqual([]);
    expect(source).toEqual([automation, paused]);
  });

  it("selects the latest run by timestamp, not response order", () => {
    const newer = { ...run, id: "newer", triggeredAt: 3000, status: "failed" as const };
    expect(latestAutomationRuns([newer, run]).get(automation.id)).toEqual(newer);
    expect(latestAutomationRuns([]).size).toBe(0);
  });

  it("does not invent next-run timestamps and respects the configured timezone", () => {
    expect(automationNextRunLabel(automation)).toBe("Not scheduled yet");
    expect(automationNextRunLabel({ ...automation, enabled: false, nextRunAt: 1 })).toBe("Paused");
    expect(automationNextRunLabel({ ...automation, nextRunAt: Date.UTC(2026, 8, 29, 3) })).toMatch(/8:30.*Asia\/Kolkata/);
    expect(automationNextRunLabel({ ...automation, trigger: { kind: "manual" } })).toBe("Run when needed");
  });

  it("derives durations only from completed timing data", () => {
    expect(automationRunDuration(run)).toBe("48s");
    expect(automationRunDuration({ ...run, completedAt: 77_000 })).toBe("1m 15s");
    expect(automationRunDuration({ ...run, status: "running", completedAt: undefined })).toBe("In progress");
    expect(automationRunDuration({ ...run, status: "queued", startedAt: undefined })).toBe("—");
  });

  it("renders an accessible overview with independent definition and run actions", () => {
    const markup = render(createElement(AutomationOverview, { automations: [automation], runs: [run], onCreate: noop, onOpen: noop, onEdit: noop }));
    expect(markup).toContain('aria-label="Search automations"');
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain('aria-label="View Morning brief"');
    expect(markup).toContain('aria-label="Run Morning brief now"');
    expect(markup).toContain('aria-label="More actions for Morning brief"');
    expect(markup).toContain('scope="col"');
    expect(markup).toContain("Completed");
    expect(markup).toContain("Review my calendar.");
  });

  it("offers explicit creation when there are no automations", () => {
    const markup = render(createElement(AutomationOverview, { automations: [], runs: [], onCreate: noop, onOpen: noop, onEdit: noop }));
    expect(markup).toContain("Create your first automation");
    expect(markup).not.toContain("automation-overview-table");
  });

  it("places the readable CRON interpretation under the raw input, without date/time pickers", () => {
    const markup = render(createElement(AutomationForm, { automation, onSaved: noop, onCancel: noop }));
    const schedule = markup.slice(markup.indexOf('data-semantic-id="automation-cron-field"'), markup.indexOf('data-semantic-id="automation-prompt-field"'));
    expect(schedule).toContain('value="30 8 * * 1-5"');
    expect(schedule).toContain("At 08:30 AM, Monday through Friday.");
    expect(schedule).toContain('aria-live="polite"');
    expect(schedule.indexOf('value="30 8 * * 1-5"')).toBeLessThan(schedule.indexOf("At 08:30 AM"));
    expect(markup).toContain('value="Asia/Kolkata"');
    expect(markup).not.toMatch(/type="(?:date|time|datetime-local)"/);
    expect(markup).not.toContain("Next run:");
    expect(markup).toContain("Save changes");
    expect(markup).not.toContain("Enable after saving");
    expect(markup).not.toContain("Show run chats in chat list");
    expect(markup).not.toContain("Webhook</button>");
  });

  it("offers only manual and schedule triggers", () => {
    const creating = render(createElement(AutomationForm, { automation: undefined, onSaved: noop, onCancel: noop }));
    expect(creating).toContain("Create automation");
    expect(creating).not.toContain("Webhook");
    expect(creating).not.toContain("Review automation");
  });

  it("enables and hides new runs by default while retaining legacy settings on edit", () => {
    const fresh = draftFor(undefined, "Asia/Kolkata", "test/test-model");
    expect(automationInput({ ...fresh, name: "Brief", prompt: "Review my calendar" })).toMatchObject({
      enabled: true, runVisibility: "hidden",
    });
    const legacy = { ...automation, enabled: false, runVisibility: "listed" as const };
    expect(automationInput(draftFor(legacy))).toMatchObject({
      enabled: false, runVisibility: "listed", prompt: "Review my calendar.",
    });
  });

  it("shows the optional schema field only for manual automations and keeps stored schemas visible", () => {
    const inputSchema = { type: "object", properties: { githubUrl: { type: "string", format: "uri" } }, required: ["githubUrl"] };
    const manual = { ...automation, trigger: { kind: "manual" as const }, inputSchema };
    const edit = render(createElement(AutomationForm, { automation: manual, onSaved: noop, onCancel: noop }));
    expect(edit).toContain('data-semantic-id="automation-input-schema-field"');
    expect(edit).toContain("githubUrl");
    expect(edit).toContain("Optional · JSON Schema");
    const scheduled = render(createElement(AutomationForm, { automation, onSaved: noop, onCancel: noop }));
    expect(scheduled).not.toContain('data-semantic-id="automation-input-schema-field"');
    const detail = render(createElement(AutomationDetails, { automation: manual, runs: [], onEdit: noop, onDeleted: noop, onOpenChat: noop }));
    expect(detail).toContain("Input arguments schema");
    expect(detail).toContain('aria-label="Run Morning brief now"');
  });

  it("shows real run history and linked chats", () => {
    const markup = render(createElement(AutomationDetails, { automation, runs: [{ ...run, status: "failed", error: "Provider unavailable" }], onEdit: noop, onDeleted: noop, onOpenChat: noop }));
    expect(markup).toContain("Run history");
    expect(markup).toContain("Provider unavailable");
    expect(markup).toContain("48s");
    expect(markup).toContain("Open chat");
    expect(markup).not.toContain("run chats are hidden");
    expect(markup).toContain("Asia/Kolkata");
  });
});
