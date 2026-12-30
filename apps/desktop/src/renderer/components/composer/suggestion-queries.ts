import type { AppCommand } from "@promi/protocol";

export interface ComposerMentionQuery {
  readonly text: string;
  readonly cursor: number;
}

/**
 * The word before the caret asks extension autocomplete when it starts with a trigger
 * character (such as `@`) at the start of the text or after whitespace. A quoted mention
 * like `@"My File` may contain spaces until its closing quote.
 */
export function composerMentionQuery(
  text: string,
  cursor: number,
  triggerCharacters: readonly string[],
): ComposerMentionQuery | undefined {
  return composerMentionStart(text, cursor, triggerCharacters) === undefined ? undefined : { text, cursor };
}

export function composerMentionStart(text: string, cursor: number, triggerCharacters: readonly string[]): number | undefined {
  if (cursor < 0 || cursor > text.length) return undefined;
  const before = text.slice(0, cursor);
  for (const trigger of triggerCharacters) {
    const quoted = before.lastIndexOf(`${trigger}"`);
    if (quoted >= 0 && (quoted === 0 || /\s/u.test(before.charAt(quoted - 1))) &&
      !/["\n]/u.test(before.slice(quoted + trigger.length + 1))) return quoted;
    const boundary = before.lastIndexOf(trigger);
    if (boundary < 0) continue;
    let start = boundary;
    while (start && !/\s/u.test(before.charAt(start - 1))) start--;
    if (before.startsWith(trigger, start) && !/["\s]/u.test(before.slice(start + trigger.length))) return start;
  }
  return undefined;
}

export function composerActiveCursor(
  text: string,
  selectionStart: number | null | undefined,
  triggerCharacters: readonly string[] | undefined,
  commands: readonly AppCommand[],
): number | undefined {
  if (selectionStart == null || !triggerCharacters || triggerCharacters.length === 0) return undefined;
  if (slashCommandQuery(text) !== undefined || slashCommandArgumentQuery(text, commands) !== undefined) {
    return undefined;
  }
  return composerMentionQuery(text, selectionStart, triggerCharacters) ? selectionStart : undefined;
}

export function slashCommandQuery(text: string): string | undefined {
  if (!text.startsWith("/") || /\s/.test(text)) return undefined;
  return text.slice(1).toLowerCase();
}

export const CONNECTIONS_COMMAND: AppCommand = {
  name: "connections",
  description: "Manage services and sign-ins",
  source: "command",
};

export function withConnectionsCommand(commands: readonly AppCommand[]): readonly AppCommand[] {
  return [CONNECTIONS_COMMAND, ...commands.filter(command => command.name.toLowerCase() !== CONNECTIONS_COMMAND.name)];
}

export function openConnections() {
  window.dispatchEvent(new Event("promi:open-connections"));
}

/** A renderer command: voice mode lives in this window, not in the chat's core session. */
export const VOICE_COMMAND: AppCommand = {
  name: "voice",
  description: "Turn voice mode on or off",
  source: "command",
};

/** The commands the menu offers: the core's, plus `/voice` while voice mode is available. */
export function withVoiceCommand(commands: readonly AppCommand[], voiceAvailable: boolean): readonly AppCommand[] {
  if (!voiceAvailable) return commands;
  return [VOICE_COMMAND, ...commands.filter((command) => command.name !== VOICE_COMMAND.name)];
}

export interface SlashCommandArgumentQuery {
  readonly command: string;
  readonly prefix: string;
}

export function slashCommandArgumentQuery(
  text: string,
  commands: readonly AppCommand[],
): SlashCommandArgumentQuery | undefined {
  const match = /^\/([^\s/]+) ([^\n]*)$/.exec(text);
  if (!match?.[1]) return undefined;
  const command = commands.find(
    (candidate) => candidate.name.toLowerCase() === match[1]?.toLowerCase(),
  );
  if (!command) return undefined;
  return { command: command.name, prefix: match[2] ?? "" };
}
