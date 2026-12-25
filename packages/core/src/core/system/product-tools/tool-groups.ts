/**
 * Which area each core tool belongs to, so search_tools can show and filter by group. A plugin's
 * tools take the plugin's own name. Tools not listed here and not from a plugin have no group.
 */
const CORE_TOOL_GROUPS: Readonly<Record<string, string>> = {
  read: "files", write: "files", edit: "files", ls: "files", grep: "files", find: "files", bash: "files",
  file_info: "files", grep_files: "files", find_files: "files",
  threads: "chats", this_thread: "chats", notify: "chats", ask_questions: "chats", present: "chats",
  wait: "scheduling", schedule: "scheduling",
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
