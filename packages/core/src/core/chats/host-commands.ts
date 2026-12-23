import { chatDisplayModeSchema } from "@promi/protocol";

/** The application reserves every host name. Restricted hosts omit reset from both
 * discovery and dispatch; they have no plugin command ingress. */
const catalogue = [
  { name: "compact", description: "Summarize older conversation context" },
  { name: "reload", description: "Reload approved resources" },
  { name: "name", description: "Rename this chat" },
  { name: "fork", description: "Fork this chat" },
  { name: "display", description: "Choose this chat's display mode", choices: chatDisplayModeSchema.options },
  { name: "reset", description: "Start a fresh context while preserving saved history" },
] as const;

export type HostCommandName = typeof catalogue[number]["name"];
export const hostCommandNames: ReadonlySet<string> = new Set(catalogue.map(command => command.name));
export function hostCommands(reset = false) {
  return catalogue.filter(command => reset || command.name !== "reset");
}

export function slashCommand(text: string) {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/u.exec(text.trim());
  return match?.[1] ? { name: match[1], args: match[2] ?? "" } : undefined;
}

export function hostCompletions(name: string, prefix: string) {
  const command = catalogue.find(c => c.name === name);
  if (!command || !("choices" in command)) return [];
  return command.choices.filter(value => value.startsWith(prefix)).map(value => ({ value, label: value }));
}
