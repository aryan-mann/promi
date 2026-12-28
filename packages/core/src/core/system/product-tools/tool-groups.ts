import type { AgentChange, AgentState } from "@promi/runtime/native";

/** The default direct tools on roots created before promi_ui. */
export const STANDARD_ROOT_MODEL_TOOLS = ["bash", "read", "write", "edit", "codemode", "search_tools", "read_tools", "call_tools", "wait", "schedule", "subagents"] as const;

/** A model-only tool cannot be reached via call_tools in pre-existing chats.
 * Extend the prior default once, preserving order and all learned names. Do
 * not override restrictions or re-add it where it was already selectable. */
export function includeDirectUi(agent: AgentState, change: AgentChange) {
  const direct = agent.modelTools;
  // Dynamic root selections inherit installed tools except for explicit exclusions.
  const offered = change.tools && "length" in change.tools
    ? change.tools.some(tool => tool.name === "promi_ui")
    : change.extensions === null && (change.tools === null || (change.tools !== undefined &&
      !change.tools.remove.some(tool => tool.name === "promi_ui")));
  if (Array.isArray(agent.tools) && !agent.tools.includes("promi_ui") &&
      Array.isArray(direct) && !direct.includes("promi_ui") && STANDARD_ROOT_MODEL_TOOLS.every(name => direct.includes(name)) &&
      offered) direct.push("promi_ui");
}

/**
 * Which area each core tool belongs to, so search_tools can show and filter by group. A plugin's
 * tools take the plugin's own name. Tools not listed here and not from a plugin have no group.
 */
const CORE_TOOL_GROUPS: Readonly<Record<string, string>> = {
  read: "files", write: "files", edit: "files", ls: "files", grep: "files", find: "files", bash: "files",
  file_info: "files", grep_files: "files", find_files: "files",
  threads: "chats", this_thread: "chats", notify: "chats", ask_questions: "chats", promi_ui: "chats", present: "chats",
  wait: "scheduling", subscriptions: "scheduling", schedule: "scheduling",
  automations: "automations",
  subagents: "subagents",
  settings: "promi", app: "promi", classify: "promi", plugins: "promi",
  connections_status: "connections", connections_sign_in: "connections",
  desktop: "desktop",
  codemode: "tools", temporary_tools: "tools", search_tools: "tools", read_tools: "tools", call_tools: "tools",
};

/** The group for one tool: core areas first, then the name of the plugin that registered it. */
export function toolGroup(name: string, owner: (name: string) => string | undefined, pluginName: (id: string) => string | undefined): string | undefined {
  const core = CORE_TOOL_GROUPS[name];
  if (core) return core;
  const extension = owner(name);
  const plugin = extension?.startsWith("plugin.") ? extension.slice("plugin.".length) : undefined;
  return plugin ? (pluginName(plugin) ?? plugin).toLowerCase() : undefined;
}
