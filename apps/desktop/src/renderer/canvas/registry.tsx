import { AppWindow, FileText, FolderGit2, FolderKanban, FolderOpen, ListTodo, Monitor, PanelsTopLeft } from "lucide-react";
import { Activity, useState, type ComponentType, type ReactNode } from "react";
import type { z } from "zod";

import { AgentMark } from "../components/AgentMark.js";
import { AskPromiCanvas } from "../components/AskPromiPanel.js";
import { FileCanvas } from "./FileCanvas.js";
import { ComputerCanvas } from "./ComputerCanvas.js";
import { FileTreeCanvas } from "./FileTreeCanvas.js";
import { McpAppCanvas } from "./McpAppCanvas.js";
import { PluginPanelCanvas } from "./PluginPanelCanvas.js";
import { ProjectCanvas } from "./ProjectCanvas.js";
import { ReviewCanvas } from "./ReviewCanvas.js";
import { TodoCanvas } from "./TodoCanvas.js";
import {
  canvasConfigSchemas,
  type CanvasKind,
  type CanvasRequest,
  type DefaultCanvasTabKey,
} from "./types.js";

interface CanvasDefinition<Schema extends z.ZodType> {
  configSchema: Schema;
  component: ComponentType<{ config: z.output<Schema>; visible: boolean }>;
  launcher?: CanvasLauncher;
  defaultTab?: DefaultCanvasTab<z.output<Schema>>;
  pinnable?(config: unknown): boolean;
  hiddenBehavior: "suspend" | "retain";
  render(config: unknown, visible?: boolean): ReactNode;
  request(config: unknown): CanvasRequest;
  tabId(config: unknown): string;
  tabTitle(config: unknown): string;
}

type CanvasIcon = ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>;

export interface CanvasLauncher {
  label: string;
  description: string;
  icon: CanvasIcon;
  config: unknown;
}

/**
 * A tab every chat starts with. The user can close it and reopen it from the tab picker. Without
 * a `config`, every tab of the kind is the default one (the project overview is per project).
 */
interface DefaultCanvasTab<Config> {
  key: DefaultCanvasTabKey;
  description: string;
  icon: CanvasIcon;
  config?: Config;
}

function defineCanvas<Schema extends z.ZodType>({
  configSchema,
  component: Component,
  hiddenBehavior = "suspend",
  launcher,
  defaultTab,
  pinnable,
  request,
  tabId,
  tabTitle,
}: {
  configSchema: Schema;
  component: ComponentType<{ config: z.output<Schema>; visible: boolean }>;
  launcher?: Omit<CanvasLauncher, "config"> & { config: z.output<Schema> };
  defaultTab?: DefaultCanvasTab<z.output<Schema>>;
  hiddenBehavior?: "suspend" | "retain";
  /** Pin the configuration across chats; each chat still owns its own live view. */
  pinnable?(config: z.output<Schema>): boolean;
  request(config: z.output<Schema>): CanvasRequest;
  tabId(config: z.output<Schema>): string;
  tabTitle(config: z.output<Schema>): string;
}): CanvasDefinition<Schema> {
  return {
    configSchema,
    component: Component,
    hiddenBehavior,
    ...(launcher ? { launcher } : {}),
    ...(defaultTab ? { defaultTab } : {}),
    ...(pinnable ? { pinnable: (config: unknown) => pinnable(configSchema.parse(config)) } : {}),
    render(config, visible = true) {
      return <Component config={configSchema.parse(config)} visible={visible} />;
    },
    request(config) {
      return request(configSchema.parse(config));
    },
    tabId(config) {
      return tabId(configSchema.parse(config));
    },
    tabTitle(config) {
      return tabTitle(configSchema.parse(config));
    },
  };
}

export const CanvasRegistry = {
  computer: defineCanvas({
    configSchema: canvasConfigSchemas.computer,
    component: ComputerCanvas,
    request: (config) => ({ kind: "computer", config }),
    tabId: ({ plugin, provider }) => `computer:${plugin}/${provider}`,
    tabTitle: () => "Computer",
  }),
  project: defineCanvas({
    configSchema: canvasConfigSchemas.project,
    component: ProjectCanvas,
    defaultTab: { key: "project", description: "Plans and threads", icon: FolderKanban },
    request: (config) => ({ kind: "project", config }),
    tabId: ({ projectId }) => `project:${projectId}`,
    tabTitle: () => "Project",
  }),
  todo: defineCanvas({
    configSchema: canvasConfigSchemas.todo,
    component: TodoCanvas,
    hiddenBehavior: "retain",
    defaultTab: { key: "todo", description: "Your todo list", icon: ListTodo, config: {} },
    request: (config) => ({ kind: "todo", config }),
    tabId: () => "todo",
    tabTitle: () => "Todo",
  }),
  promi: defineCanvas({
    configSchema: canvasConfigSchemas.promi,
    component: AskPromiCanvas,
    defaultTab: { key: "promi", description: "Open Main Chat", icon: AgentMark, config: {} },
    request: (config) => ({ kind: "promi", config }),
    tabId: () => "promi",
    tabTitle: () => "Promi",
  }),
  file_tree: defineCanvas({
    configSchema: canvasConfigSchemas.file_tree,
    component: FileTreeCanvas,
    launcher: {
      label: "Files",
      description: "Browse another folder",
      icon: FolderOpen,
      config: { path: "" },
    },
    defaultTab: { key: "workspace", description: "Shared workspace folder", icon: FolderOpen, config: {} },
    pinnable: ({ path }) => Boolean(path),
    request: (config) => ({ kind: "file_tree", config }),
    tabId: ({ path }) => path === undefined
      ? "workspace"
      : path
        ? `file-tree:${path}`
        : "file-tree:new",
    tabTitle: ({ path }) => path === undefined
      ? "Workspace"
      : path
        ? `Files: ${path.split(/[\\/]/).filter(Boolean).at(-1) ?? path}`
        : "Files",
  }),
  file: defineCanvas({
    configSchema: canvasConfigSchemas.file,
    component: FileCanvas,
    hiddenBehavior: "retain",
    pinnable: () => true,
    request: (config) => ({ kind: "file", config }),
    tabId: ({ path }) => `file:${path}`,
    tabTitle: ({ path }) => path.split(/[\\/]/).at(-1) || path,
  }),
  review: defineCanvas({
    configSchema: canvasConfigSchemas.review,
    component: ReviewCanvas,
    launcher: {
      label: "Review changes",
      description: "Comment on changes",
      icon: FolderGit2,
      config: { repoPath: "" },
    },
    pinnable: ({ repoPath }) => Boolean(repoPath),
    request: (config) => ({ kind: "review", config }),
    tabId: ({ repoPath }) => `review:${repoPath || "new"}`,
    tabTitle: ({ repoPath }) => repoPath
      ? `Review ${repoPath.split(/[\\/]/).at(-1) || repoPath}`
      : "Review",
  }),
  plugin_panel: defineCanvas({
    configSchema: canvasConfigSchemas.plugin_panel,
    component: PluginPanelCanvas,
    hiddenBehavior: "retain",
    pinnable: () => true,
    request: (config) => ({ kind: "plugin_panel", config }),
    tabId: ({ plugin, id }) => `plugin-panel:${plugin}/${id}`,
    tabTitle: ({ title }) => title,
  }),
  mcp_app: defineCanvas({
    configSchema: canvasConfigSchemas.mcp_app,
    component: McpAppCanvas,
    hiddenBehavior: "retain",
    request: (config) => ({ kind: "mcp_app", config }),
    tabId: ({ appId }) => `mcp-app:${appId}`,
    tabTitle: ({ toolName }) => `App: ${toolName}`.slice(0, 60),
  }),
} satisfies {
  [Kind in CanvasKind]: CanvasDefinition<(typeof canvasConfigSchemas)[Kind]>;
};

export interface CanvasTab {
  /** A chat link opened this file just for the current peek. */
  preview?: true;
  id: string;
  title: string;
  request: CanvasRequest;
  /** Set on the tabs every chat starts with; the user's layout decides whether they show. */
  defaultKey: DefaultCanvasTabKey | undefined;
  /** Set when the user pinned the tab, so it shows in every chat on this device. */
  pinned?: true;
  /** On a pinned tab: this chat had opened it itself, so it stays here when it is unpinned. */
  openedHere?: true;
}

export interface LaunchableCanvasTab extends Omit<CanvasLauncher, "config"> {
  tab: CanvasTab;
}

export const launchableCanvasTabs: readonly LaunchableCanvasTab[] = Object.values(
  CanvasRegistry,
).flatMap((definition) => {
  if (!definition.launcher) return [];
  const { label, description, icon } = definition.launcher;
  const config = definition.launcher.config;
  return [{
    label,
    description,
    icon,
    tab: tabFromDefinition(definition, config),
  }];
});

/** The tab for a default key, or nothing when it does not apply (no project outside projects). */
export function defaultCanvasTab(key: DefaultCanvasTabKey, projectId: string | undefined): CanvasTab | undefined {
  switch (key) {
    case "project":
      return projectId ? canvasTab({ kind: "project", config: { projectId } }) : undefined;
    case "todo":
      return canvasTab({ kind: "todo", config: {} });
    case "promi":
      return canvasTab({ kind: "promi", config: {} });
    case "workspace":
      return canvasTab({ kind: "file_tree", config: {} });
  }
}

/** The tab picker entry that reopens a closed default tab. */
export function defaultCanvasTabLauncher(tab: CanvasTab): LaunchableCanvasTab | undefined {
  const defaultTab = CanvasRegistry[tab.request.kind].defaultTab;
  if (!defaultTab || tab.defaultKey === undefined || !canCloseCanvasTab(tab)) return undefined;
  return { label: tab.title, description: defaultTab.description, icon: defaultTab.icon, tab };
}

const KIND_ICONS: Partial<Record<CanvasKind, CanvasIcon>> = {
  file: FileText,
  computer: Monitor,
  plugin_panel: PanelsTopLeft,
  mcp_app: AppWindow,
};

/** The icon that stands for a tab on the canvas island. */
export function canvasTabIcon(tab: CanvasTab): CanvasIcon {
  const definition: CanvasDefinition<z.ZodType> = CanvasRegistry[tab.request.kind];
  if (tab.defaultKey !== undefined && definition.defaultTab) return definition.defaultTab.icon;
  return KIND_ICONS[tab.request.kind] ?? definition.launcher?.icon ?? FileText;
}

/** Promi can collapse, but its entry stays on the rail. */
export function canCloseCanvasTab(tab: CanvasTab): boolean {
  return tab.defaultKey !== "promi";
}

/** Whether the user can pin a tab to every chat. Default tabs are already in every chat. */
export function canPinCanvasTab(tab: CanvasTab): boolean {
  const definition: CanvasDefinition<z.ZodType> = CanvasRegistry[tab.request.kind];
  return tab.defaultKey === undefined && definition.pinnable?.(tab.request.config) === true;
}

export function canvasTab(request: CanvasRequest): CanvasTab {
  const definition = CanvasRegistry[request.kind];
  return tabFromDefinition(definition, request.config);
}

function tabFromDefinition(
  definition: CanvasDefinition<z.ZodType>,
  config: unknown,
): CanvasTab {
  return {
    id: definition.tabId(config),
    title: definition.tabTitle(config),
    request: definition.request(config),
    defaultKey: isDefaultTab(definition, config) ? definition.defaultTab?.key : undefined,
  };
}

function isDefaultTab(definition: CanvasDefinition<z.ZodType>, config: unknown): boolean {
  const defaultTab = definition.defaultTab;
  if (!defaultTab) return false;
  return defaultTab.config === undefined || definition.tabId(config) === definition.tabId(defaultTab.config);
}

/** Mount only when first shown; embedded pages keep their bridge alive while ordinary views suspend. */
export function CanvasContent({ request, visible = true }: { request: CanvasRequest; visible?: boolean }) {
  const [opened, setOpened] = useState(visible);
  if (visible && !opened) setOpened(true);
  if (!opened && !visible) return null;
  const definition = CanvasRegistry[request.kind];
  return <Activity mode={visible || definition.hiddenBehavior === "retain" ? "visible" : "hidden"}>
    {definition.render(request.config, visible)}
  </Activity>;
}
