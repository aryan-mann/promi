const CHILD_FILE_ALIASES: Readonly<Record<string, string>> = {
  promi_read: "read", promi_ls: "ls", promi_grep: "grep", promi_find: "find",
  until_bash: "bash",
  promi_write: "write", promi_edit: "edit",
};

/** Other names a tool answers to in security policies, so a rule written for `read` also covers a child's file tool. */
export function toolPolicyAliases(tool: string): readonly string[] {
  const alias = CHILD_FILE_ALIASES[tool];
  return typeof alias === "string" ? [alias] : [];
}
