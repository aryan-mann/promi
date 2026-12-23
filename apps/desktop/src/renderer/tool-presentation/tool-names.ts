const niceToolNames = new Map<string, string>();
const ACTION_WORDS = new Set([
  "add",
  "archive",
  "browse",
  "call",
  "check",
  "choose",
  "connect",
  "create",
  "delete",
  "draft",
  "download",
  "fetch",
  "find",
  "get",
  "list",
  "lookup",
  "modify",
  "read",
  "reply",
  "remove",
  "run",
  "search",
  "select",
  "send",
  "summarize",
  "query",
  "open",
  "restore",
  "upload",
  "update",
  "wait",
  "write",
]);
const DISPLAY_WORDS: Readonly<Record<string, string>> = {
  api: "API",
  github: "GitHub",
  gmail: "Gmail",
  google: "Google",
  html: "HTML",
  id: "ID",
  json: "JSON",
  lookup: "Look Up",
  pdf: "PDF",
  slack: "Slack",
  sql: "SQL",
  url: "URL",
};

/** Cache a readable display name while allowing exact product overrides when needed. */
export function niceToolName(toolName: string): string {
  const cached = niceToolNames.get(toolName);
  if (cached) return cached;
  const generated = generateNiceToolName(toolName);
  niceToolNames.set(toolName, generated);
  return generated;
}

export function registerNiceToolName(toolName: string, displayName: string): () => void {
  const previous = niceToolNames.get(toolName);
  niceToolNames.set(toolName, displayName.trim() || generateNiceToolName(toolName));
  return () => {
    if (previous) niceToolNames.set(toolName, previous);
    else niceToolNames.delete(toolName);
  };
}

function generateNiceToolName(toolName: string): string {
  const connector = /^(.+?)_[0-9a-f-]{6,}__(.+)$/i.exec(toolName);
  const rawParts = connector
    ? [...splitToolName(connector[1] as string), ...splitToolName(connector[2] as string)]
    : splitToolName(toolName);
  const parts = rawParts.filter(
    (part, index) =>
      !/^[0-9a-f]{6,}$/i.test(part) &&
      rawParts.findIndex((candidate) => candidate.toLocaleLowerCase() === part.toLocaleLowerCase()) === index,
  );
  const actionIndex = parts.findIndex((part) => ACTION_WORDS.has(part.toLocaleLowerCase()));
  if (actionIndex > 0) {
    const [action] = parts.splice(actionIndex, 1);
    if (action) parts.unshift(action);
  }
  return parts.map(displayWord).join(" ") || "Tool";
}

function splitToolName(toolName: string): string[] {
  return toolName.split(/[_\-\s]+/).map((part) => part.trim()).filter(Boolean);
}

function displayWord(word: string): string {
  const normalized = word.toLocaleLowerCase();
  return DISPLAY_WORDS[normalized] ?? `${normalized[0]?.toLocaleUpperCase() ?? ""}${normalized.slice(1)}`;
}
