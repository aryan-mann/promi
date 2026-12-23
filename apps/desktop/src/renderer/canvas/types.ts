import { computerCanvasConfigSchema, mcpAppConfigSchema, presentFileConfigSchema, type CanvasPresentationItem } from "@promi/protocol";
import { z } from "zod";

export const canvasConfigSchemas = {
  computer: computerCanvasConfigSchema,
  project: z.object({ projectId: z.uuid() }).strict(),
  todo: z.object({}).strict(),
  promi: z.object({}).strict(),
  file_tree: z.object({ path: z.string().max(4_096).optional() }).strict(),
  file: presentFileConfigSchema,
  review: z.object({ repoPath: z.string().max(4_096) }).strict(),
  /** A plugin's thread panel (plugin host API 2) for the current chat. */
  plugin_panel: z.object({ plugin: z.string().min(1).max(128), id: z.string().min(1).max(64), title: z.string().min(1).max(60) }).strict(),
  /** An MCP App session the MCP Connections adapter handed to Promi. */
  mcp_app: mcpAppConfigSchema,
};

export type CanvasKind = keyof typeof canvasConfigSchemas;

/** Tabs every chat starts with, in their initial order. Each can be closed and reopened. */
export const defaultCanvasTabKeys = ["project", "todo", "workspace", "promi"] as const;
export type DefaultCanvasTabKey = (typeof defaultCanvasTabKeys)[number];
export type CanvasConfig<Kind extends CanvasKind> = z.output<
  (typeof canvasConfigSchemas)[Kind]
>;
export type CanvasRequest = {
  [Kind in CanvasKind]: { kind: Kind; config: CanvasConfig<Kind> };
}[CanvasKind];

export function canvasRequest<Kind extends CanvasKind>(
  kind: Kind,
  config: CanvasConfig<Kind>,
): { kind: Kind; config: CanvasConfig<Kind> } {
  return { kind, config };
}

export function presentedItemRequest(item: CanvasPresentationItem): CanvasRequest {
  if (item.kind === "local_review") {
    return { kind: "review", config: item.config };
  }
  return item;
}
