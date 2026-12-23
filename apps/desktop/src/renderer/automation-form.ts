import type { Automation, AutomationCreate, ThinkingLevel } from "@promi/protocol";
import cronstrue from "cronstrue";
import { z } from "zod";

export interface AutomationDraft {
  name: string;
  enabled: boolean;
  triggerKind: "schedule" | "manual";
  cron: string;
  timezone: string;
  prompt: string;
  runVisibility: "listed" | "hidden";
  modelRef: string;
  thinkingLevel: ThinkingLevel;
  inputSchemaText: string;
}

export function draftFor(
  automation: Automation | undefined,
  timezone?: string,
  defaultModelRef = "",
  defaultThinkingLevel: ThinkingLevel = "off",
): AutomationDraft {
  return {
    name: automation?.name ?? "",
    enabled: automation?.enabled ?? true,
    triggerKind: automation?.trigger.kind ?? "schedule",
    cron: automation?.trigger.kind === "schedule" ? automation.trigger.cron : "0 8 * * *",
    timezone: automation?.trigger.kind === "schedule" ? automation.trigger.timezone : timezone ?? "",
    prompt: automation?.prompt ?? "",
    runVisibility: automation?.runVisibility ?? "hidden",
    modelRef: automation?.model
      ? `${automation.model.provider}/${automation.model.id}`
      : defaultModelRef,
    thinkingLevel: automation?.thinkingLevel ?? defaultThinkingLevel,
    inputSchemaText: automation?.inputSchema ? JSON.stringify(automation.inputSchema, null, 2) : "",
  };
}

export function automationInput(draft: AutomationDraft): AutomationCreate {
  const model = parseModelRef(draft.modelRef);
  if (!model) throw new Error("Choose a model for this automation");
  let inputSchema: AutomationCreate["inputSchema"];
  if (draft.triggerKind === "manual" && draft.inputSchemaText.trim()) {
    let parsed: unknown;
    try { parsed = JSON.parse(draft.inputSchemaText); }
    catch { throw new Error("Input schema must be valid JSON."); }
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
      throw new Error("Input schema must be a JSON object.");
    }
    inputSchema = z.record(z.string(), z.json()).parse(parsed);
  }
  return {
    name: draft.name,
    enabled: draft.enabled,
    trigger: draft.triggerKind === "schedule"
      ? { kind: "schedule", cron: draft.cron, timezone: draft.timezone }
      : { kind: "manual" },
    prompt: draft.prompt,
    runVisibility: draft.runVisibility,
    ...(inputSchema ? { inputSchema } : {}),
    model,
    thinkingLevel: draft.thinkingLevel,
  };
}

function parseModelRef(value: string): { provider: string; id: string } | undefined {
  const separator = value.indexOf("/");
  if (separator <= 0 || separator === value.length - 1) return undefined;
  return { provider: value.slice(0, separator), id: value.slice(separator + 1) };
}

export function describeCron(cron: string): string {
  try {
    return `${cronstrue.toString(cron.trim(), { throwExceptionOnParseError: true })}.`;
  } catch {
    return "Enter a valid cron expression.";
  }
}