import type { HistoryState } from "@tanstack/react-router";
import { z } from "zod";
import { AppRoute } from "../../scripts/app-routes.mjs";

// Only navigation metadata lives here. Never follow a return URL or store form drafts in history.
const id = z.string().trim().min(1).max(256);
const origin = z.discriminatedUnion("to", [
  z.object({ to: z.literal(AppRoute.Chat), search: z.object({ chat: id.optional() }) }),
  z.object({ to: z.literal(AppRoute.Project), params: z.object({ projectId: id }) }),
]);
const view = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("overview") }), z.object({ kind: z.literal("create") }),
  z.object({ kind: z.literal("details"), id }), z.object({ kind: z.literal("edit"), id }),
]);
export type AutomationView = z.infer<typeof view>;
const entry = z.object({ pageOrigin: origin.optional(), automationView: view.optional(), returnToAutomations: z.literal(true).optional() });

export function pageEntry(chat: string | undefined, projectId: string | undefined) {
  const pageOrigin: z.infer<typeof origin> = projectId ? { to: AppRoute.Project, params: { projectId } }
    : { to: AppRoute.Chat, search: { chat } };
  return (previous: HistoryState) => ({ ...previous, pageOrigin, returnToAutomations: undefined, automationView: undefined });
}

export function automationView(state: unknown): AutomationView {
  return entry.safeParse(state).data?.automationView ?? { kind: "overview" };
}

export function showAutomation(automationView: AutomationView) {
  return (previous: HistoryState) => ({ ...previous, automationView, returnToAutomations: undefined });
}

// Settings can sit over Automations. Keep the underlying conversation, never a cycle of utilities.
export function settingsOverAutomations(previous: HistoryState) {
  const current = automationView(previous);
  const resume: AutomationView = "id" in current ? { kind: "details", id: current.id } : { kind: "overview" };
  return { ...previous, automationView: resume, returnToAutomations: true };
}

export function pageExit(state: unknown) {
  const data = entry.safeParse(state).data;
  if (data?.returnToAutomations) return { to: AppRoute.Automations, search: {}, state: showAutomation(automationView(state)) } as const;
  return data?.pageOrigin ?? { to: AppRoute.Chat, search: {} } as const;
}
