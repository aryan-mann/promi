import { describe, expect, it } from "vitest";

import {
  automationInput,
  describeCron,
  draftFor,
} from "./automation-form.js";

describe("automation page values", () => {
  it("describes a cron schedule without claiming it uses the browser timezone", () => {
    expect(describeCron("0 8 * * 1-5")).toBe(
      "At 08:00 AM, Monday through Friday.",
    );
    expect(describeCron("not cron")).toBe("Enter a valid cron expression.");
  });

  it("uses the selected timezone rather than silently using the browser timezone", () => {
    expect(automationInput({
      name: "Morning review",
      enabled: true,
      triggerKind: "schedule",
      inputSchemaText: "",
      cron: "0 8 * * 1-5",
      timezone: "Asia/Kolkata",
      prompt: "Review my queue.",
      runVisibility: "hidden",
      modelRef: "example/model-a",
      thinkingLevel: "medium",
    })).toEqual({
      name: "Morning review",
      enabled: true,
      trigger: {
        kind: "schedule",
        cron: "0 8 * * 1-5",
        timezone: "Asia/Kolkata",
      },
      prompt: "Review my queue.",
      runVisibility: "hidden",
      model: { provider: "example", id: "model-a" },
      thinkingLevel: "medium",
    });
  });

  it("preserves an existing schedule timezone even when the user's default changes", () => {
    const automation = { id: "00000000-0000-4000-8000-000000000010", revision: 1, name: "Existing", enabled: true,
      trigger: { kind: "schedule" as const, cron: "0 8 * * *", timezone: "America/Los_Angeles" },
      prompt: "Review", runVisibility: "hidden" as const,
      model: { provider: "example", id: "model-a" }, thinkingLevel: "medium" as const,
      createdAt: 1, updatedAt: 1 };
    expect(automationInput(draftFor(automation, "Asia/Kolkata")).trigger).toEqual(automation.trigger);
    expect(draftFor(undefined, "Asia/Kolkata").timezone).toBe("Asia/Kolkata");
    expect(draftFor(undefined).timezone).toBe("");
  });

  it("creates a manual definition without an automatic trigger", () => {
    expect(automationInput({
      name: "Review queue",
      enabled: true,
      triggerKind: "manual",
      inputSchemaText: "",
      cron: "0 8 * * *",
      timezone: "",
      prompt: "Review my queue.",
      runVisibility: "hidden",
      modelRef: "example/model-a",
      thinkingLevel: "medium",
    }).trigger).toEqual({ kind: "manual" });
  });

  it("accepts an optional manual JSON Schema and never attaches it to schedules", () => {
    const draft = {
      ...draftFor(undefined, "UTC", "example/model-a"),
      name: "Review PR",
      prompt: "Review the PR supplied at run time.",
      triggerKind: "manual" as const,
      inputSchemaText: '{"type":"object","properties":{"githubUrl":{"type":"string","format":"uri"}},"required":["githubUrl"]}',
    };
    expect(automationInput(draft).inputSchema).toMatchObject({ type: "object", required: ["githubUrl"] });
    expect(automationInput({ ...draft, triggerKind: "schedule" }).inputSchema).toBeUndefined();
    expect(() => automationInput({ ...draft, inputSchemaText: "{" })).toThrow(/valid JSON/);
    expect(() => automationInput({ ...draft, inputSchemaText: "[]" })).toThrow(/JSON object/);
  });
});
