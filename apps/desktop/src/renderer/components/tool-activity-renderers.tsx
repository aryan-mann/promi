import {
  uiToolInputSchema,
  type AppInteraction,
  type AppInteractionResponse,
} from "@promi/protocol";
import type { ComponentType } from "react";

import {
  normalizeWorkToolEntry,
  type ToolWorkEntry,
} from "../assistant-work.js";
import { BashToolActivity } from "./BashToolActivity.js";
import { McpScriptToolActivity } from "./McpScriptToolActivity.js";
import { UiToolActivity } from "./UiToolActivity.js";

export interface ToolActivityRendererProps {
  entry: ToolWorkEntry;
  interactions: readonly Extract<AppInteraction, { kind: "ui" }>[];
  onRespond(response: AppInteractionResponse): Promise<void>;
}

export interface ToolActivityRendererRegistration {
  component: ComponentType<ToolActivityRendererProps>;
  keepWorkSectionExpanded?: boolean | ((entry: ToolWorkEntry) => boolean);
  renderSeparately?: boolean;
}

function RegisteredUiToolActivity({
  entry,
  interactions,
  onRespond,
}: ToolActivityRendererProps) {
  return (
    <UiToolActivity
      entry={entry}
      interaction={interactions.find(
        (item) => item.toolCallId === entry.content.toolCallId,
      )}
      onRespond={onRespond}
    />
  );
}

const toolActivityRenderers: ReadonlyMap<string, ToolActivityRendererRegistration> =
  new Map<string, ToolActivityRendererRegistration>([
    ["bash", { component: BashToolActivity }],
    ["mcpScript", { component: McpScriptToolActivity }],
    // Pi's codemode script tool takes the same JavaScript `code` argument.
    ["codemode", { component: McpScriptToolActivity }],
    ["ui", {
      component: RegisteredUiToolActivity,
      keepWorkSectionExpanded: (entry) => {
        const parsed = uiToolInputSchema.safeParse(normalizeWorkToolEntry(entry).input);
        return !parsed.success || !("kind" in parsed.data) || parsed.data.kind !== "questions";
      },
      renderSeparately: true,
    }],
  ]);

export function toolActivityRendererFor(
  entry: ToolWorkEntry,
): ToolActivityRendererRegistration | undefined {
  return toolActivityRenderers.get(normalizeWorkToolEntry(entry).toolName);
}

export function toolActivityRendersSeparately(entry: ToolWorkEntry): boolean {
  return toolActivityRendererFor(entry)?.renderSeparately ?? false;
}

export function toolActivityKeepsWorkOpen(entry: ToolWorkEntry): boolean {
  const configured = toolActivityRendererFor(entry)?.keepWorkSectionExpanded;
  return typeof configured === "function" ? configured(entry) : configured ?? false;
}
