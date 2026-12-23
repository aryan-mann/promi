import { completeComposerSuggestion, getComposerAutocomplete, listCommandCompletions, listComposerSuggestions } from "@promi/client";
import type { AppCommand, AppCommandCompletion, ComposerSuggestionItem, CoreConnection } from "@promi/protocol";
import { skipToken, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";

import type { ComposerSubmitMode } from "../../composer-submit.js";
import { usePluginReferences } from "../plugin-references.js";
import { insertReference, referenceMentions } from "./reference-mentions.js";
import { ComposerCommandList } from "../ComposerCommandList.js";
import { Command, CommandEmpty, CommandGroup, CommandItem } from "../ui/command.js";
import { PopoverContent } from "../ui/popover.js";
import { toast } from "../ui/toast.js";
import {
  composerActiveCursor, composerMentionQuery, slashCommandArgumentQuery, slashCommandQuery,
  type ComposerMentionQuery, type SlashCommandArgumentQuery, VOICE_COMMAND, CONNECTIONS_COMMAND, openConnections,
} from "./suggestion-queries.js";

/** Slash commands and extension autocomplete share selection, dismissal, and keyboard ownership. */
export function useComposerSuggestions({
  connection, sessionId, extensionGeneration, disabled, commands, allCommands,
  text, textRef, updateDraftText, textarea, runVoiceCommand,
}: {
  connection: CoreConnection | undefined;
  sessionId: string | undefined;
  extensionGeneration: number | undefined;
  disabled: boolean;
  commands: readonly AppCommand[];
  allCommands: readonly AppCommand[];
  text: string;
  textRef: RefObject<string>;
  updateDraftText(text: string): void;
  textarea: RefObject<HTMLTextAreaElement | null>;
  runVoiceCommand(): void;
}) {
  // The caret drives extension autocomplete such as `@` file mentions.
  const [cursor, setCursor] = useState<number>();
  const cursorRef = useRef<number | undefined>(undefined);
  const triggerCharactersRef = useRef<readonly string[] | undefined>(undefined);
  const syncCursor = useCallback((nextText: string, selectionStart: number | null | undefined) => {
    const nextCursor = composerActiveCursor(
      nextText,
      selectionStart,
      triggerCharactersRef.current,
      commands,
    );
    if (cursorRef.current === nextCursor) return;
    cursorRef.current = nextCursor;
    setCursor(nextCursor);
  }, [commands]);
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0);
  const [commandMenuDismissed, setCommandMenuDismissed] = useState(false);
  const composerAnchor = useRef<HTMLDivElement>(null);
  const commandQuery = slashCommandQuery(text);
  // Only core commands have argument suggestions.
  const argumentQuery = slashCommandArgumentQuery(text, commands);
  const [completionRequest, setCompletionRequest] = useState<SlashCommandArgumentQuery>();
  const matchingCommands =
    commandQuery === undefined
      ? []
      : allCommands.filter((command) => {
          const searchable = `${command.name} ${command.description} ${command.argumentHint ?? ""}`.toLowerCase();
          return searchable.includes(commandQuery);
        });
  useEffect(() => {
    if (!argumentQuery || commandMenuDismissed || disabled) {
      setCompletionRequest(undefined);
      return;
    }
    const timer = window.setTimeout(() => setCompletionRequest(argumentQuery), 120);
    return () => window.clearTimeout(timer);
  }, [
    argumentQuery?.command,
    argumentQuery?.prefix,
    commandMenuDismissed,
    disabled,
  ]);
  const completionRequestIsCurrent =
    completionRequest?.command === argumentQuery?.command &&
    completionRequest?.prefix === argumentQuery?.prefix;
  const { data: argumentCompletions = [] } = useQuery({
    queryKey: [
      "command-completions",
      connection?.httpOrigin,
      sessionId,
      completionRequest?.command,
      completionRequest?.prefix,
    ],
    queryFn:
      connection && sessionId && completionRequest && completionRequestIsCurrent
        ? ({ signal }) => listCommandCompletions(
            connection,
            sessionId,
            completionRequest.command,
            completionRequest.prefix,
            signal,
          )
        : skipToken,
    staleTime: 0,
    gcTime: 0,
  });
  const selectedCommand =
    matchingCommands[Math.min(selectedCommandIndex, Math.max(0, matchingCommands.length - 1))];
  const selectedArgument =
    argumentCompletions[Math.min(selectedCommandIndex, Math.max(0, argumentCompletions.length - 1))];
  const commandMenuOpen =
    commandQuery !== undefined && allCommands.length > 0 && !commandMenuDismissed && !disabled;
  const argumentMenuOpen =
    argumentQuery !== undefined &&
    completionRequestIsCurrent &&
    argumentCompletions.length > 0 &&
    !commandMenuDismissed &&
    !disabled;
  const slashMenuOpen = commandMenuOpen || argumentMenuOpen;
  const { data: autocomplete } = useQuery({
    queryKey: ["composer-autocomplete", connection?.httpOrigin, sessionId, extensionGeneration],
    queryFn: connection && sessionId
      ? ({ signal }) => getComposerAutocomplete(connection, sessionId, signal)
      : skipToken,
    staleTime: 30_000,
  });
  const references = usePluginReferences(connection);
  // Track the caret even if the catalogue is still arriving.
  triggerCharactersRef.current = ["@", ...(autocomplete?.triggerCharacters ?? [])];
  const referenceItems = references.size && sessionId && cursor !== undefined && commandQuery === undefined && argumentQuery === undefined
    ? referenceMentions(references.values(), text, cursor) : [];
  // Only forward triggers the host provider itself advertised.
  const mentionQuery =
    commandQuery === undefined && argumentQuery === undefined && autocomplete
      ? composerMentionQuery(text, cursor ?? text.length, autocomplete.triggerCharacters)
      : undefined;
  const [mentionRequest, setMentionRequest] = useState<ComposerMentionQuery>();
  useEffect(() => {
    if (!mentionQuery || commandMenuDismissed || disabled) {
      setMentionRequest(undefined);
      return;
    }
    const timer = window.setTimeout(() => setMentionRequest(mentionQuery), 120);
    return () => window.clearTimeout(timer);
  }, [mentionQuery?.text, mentionQuery?.cursor, commandMenuDismissed, disabled]);
  const mentionRequestIsCurrent =
    mentionRequest !== undefined &&
    mentionRequest.text === mentionQuery?.text &&
    mentionRequest.cursor === mentionQuery.cursor;
  const { data: mentionSuggestions } = useQuery({
    queryKey: ["composer-suggestions", connection?.httpOrigin, sessionId, mentionRequest?.text, mentionRequest?.cursor],
    queryFn:
      connection && sessionId && mentionRequest && mentionRequestIsCurrent
        ? ({ signal }) => listComposerSuggestions(connection, sessionId, mentionRequest, signal)
        : skipToken,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const remoteItems = mentionRequestIsCurrent ? mentionSuggestions?.items ?? [] : [];
  const mentionItems = [...referenceItems, ...remoteItems];
  const mentionMenuOpen =
    !slashMenuOpen && mentionItems.length > 0 && !commandMenuDismissed && !disabled;
  const selectedMention =
    mentionItems[Math.min(selectedCommandIndex, Math.max(0, mentionItems.length - 1))];
  const completionMenuOpen = slashMenuOpen || mentionMenuOpen;

  useEffect(() => {
    setSelectedCommandIndex(0);
  }, [argumentQuery?.command, argumentQuery?.prefix, commandQuery, text, cursor]);

  const chooseCommand = (command: AppCommand): void => {
    if (command === CONNECTIONS_COMMAND) {
      updateDraftText("");
      setCommandMenuDismissed(false);
      openConnections();
      return;
    }
    if (command === VOICE_COMMAND) {
      runVoiceCommand();
      return;
    }
    updateDraftText(`/${command.name} `);
    setCommandMenuDismissed(false);
    requestAnimationFrame(() => textarea.current?.focus());
  };

  const chooseArgument = (
    query: SlashCommandArgumentQuery,
    completion: AppCommandCompletion,
  ): void => {
    updateDraftText(`/${query.command} ${completion.value}`);
    setCommandMenuDismissed(true);
    requestAnimationFrame(() => textarea.current?.focus());
  };

  const applyMention = (completed: { text: string; cursor: number }): void => {
    updateDraftText(completed.text);
    syncCursor(completed.text, completed.cursor);
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(completed.cursor, completed.cursor);
    });
  };

  const chooseMention = (item: ComposerSuggestionItem | typeof referenceItems[number]): void => {
    if ("reference" in item) {
      if (cursor === undefined || textRef.current !== text || textarea.current?.selectionStart !== cursor) return;
      setCommandMenuDismissed(true);
      applyMention(insertReference(text, item.start, cursor, item.reference));
      return;
    }
    const suggestions = mentionSuggestions;
    const request = mentionRequest;
    if (!connection || !sessionId || !suggestions || !request) return;
    setCommandMenuDismissed(true);
    void completeComposerSuggestion(connection, sessionId, {
      text: request.text,
      cursor: request.cursor,
      item,
      prefix: suggestions.prefix,
      generation: suggestions.generation,
    }).then((completed) => {
      // Typing after the menu opened wins over a late completion.
      if (textRef.current !== request.text) return;
      applyMention(completed);
    }, (error: unknown) => {
      toast.add({
        title: "Could not apply the suggestion",
        description: error instanceof Error ? error.message : "Try again",
        type: "error",
      });
    });
  };

  const handleKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    submit: (mode?: ComposerSubmitMode) => Promise<void>,
  ): void => {
    if (completionMenuOpen && event.key === "Escape") {
      event.preventDefault();
      setCommandMenuDismissed(true);
      return;
    }
    if (mentionMenuOpen) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        setSelectedCommandIndex((current) => (current + direction + mentionItems.length) % mentionItems.length);
        return;
      }
      if ((event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) && selectedMention) {
        event.preventDefault();
        chooseMention(selectedMention);
        return;
      }
    }
    const completionCount = argumentMenuOpen ? argumentCompletions.length : matchingCommands.length;
    if (completionMenuOpen && completionCount > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        setSelectedCommandIndex((current) => {
          const next = current + direction;
          return (next + completionCount) % completionCount;
        });
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        if (argumentMenuOpen && argumentQuery && selectedArgument) {
          chooseArgument(argumentQuery, selectedArgument);
        } else if (selectedCommand === VOICE_COMMAND || selectedCommand === CONNECTIONS_COMMAND) {
          // Tab completes; Enter runs it.
          updateDraftText(`/${selectedCommand.name}`);
        } else if (selectedCommand) {
          chooseCommand(selectedCommand);
        }
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (argumentMenuOpen && argumentQuery && selectedArgument) {
          chooseArgument(argumentQuery, selectedArgument);
        } else if (selectedCommand) {
          if (text.toLowerCase() === `/${selectedCommand.name.toLowerCase()}`) void submit();
          else chooseCommand(selectedCommand);
        }
        return;
      }
    }
    // Enter sends and Shift+Enter inserts a newline, matching the convention users expect from
    // chat apps rather than from text editors. Alt+Enter queues instead of steering a running reply.
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit(event.altKey ? "queue" : "default");
    }
  };

  const popup = (
    <PopoverContent
      anchor={composerAnchor}
      side="top"
      align="start"
      sideOffset={8}
      className="composer-command-popover"
      initialFocus={false}
    >
      <Command
        shouldFilter={false}
        value={mentionMenuOpen
          ? selectedMention?.value ?? ""
          : argumentMenuOpen ? selectedArgument?.value ?? "" : selectedCommand?.name ?? ""}
        onValueChange={(value) => {
          const index = mentionMenuOpen
            ? mentionItems.findIndex((item) => item.value === value)
            : argumentMenuOpen
              ? argumentCompletions.findIndex((completion) => completion.value === value)
              : matchingCommands.findIndex((command) => command.name === value);
          if (index >= 0) setSelectedCommandIndex(index);
        }}
      >
        <ComposerCommandList>
          <CommandEmpty>
            {argumentMenuOpen ? "No matching options." : "No matching commands."}
          </CommandEmpty>
          {mentionMenuOpen ? (
            <CommandGroup heading="Suggestions">
              {mentionItems.map((item) => (
                <CommandItem
                  key={item.value}
                  value={item.value}
                  keywords={[item.label, item.description ?? ""]}
                  onSelect={() => chooseMention(item)}
                >
                  <div className="composer-command-copy">
                    <span className="max-w-[65%]"><code className="truncate">{item.label}</code></span>
                    {item.description ? <p>{item.description}</p> : null}
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : argumentMenuOpen && argumentQuery ? (
            <CommandGroup heading={`/${argumentQuery.command} options`}>
              {argumentCompletions.map((completion) => (
                <CommandItem
                  key={completion.value}
                  value={completion.value}
                  keywords={[completion.label, completion.description ?? ""]}
                  onSelect={() => chooseArgument(argumentQuery, completion)}
                >
                  <div className="composer-command-copy">
                    <span><code>{completion.label}</code></span>
                    {completion.description ? <p>{completion.description}</p> : null}
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : (
            <CommandGroup>
              {matchingCommands.map((command) => (
                <CommandItem
                  key={command.name}
                  value={command.name}
                  keywords={[command.description, command.argumentHint ?? ""]}
                  onSelect={() => chooseCommand(command)}
                >
                  <div className="composer-command-copy">
                    <span>
                      <code>/{command.name}</code>
                      {command.argumentHint ? <small>{command.argumentHint}</small> : null}
                    </span>
                    <p>{command.description}</p>
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </ComposerCommandList>
      </Command>
    </PopoverContent>
  );

  return {
    anchor: composerAnchor,
    open: completionMenuOpen,
    dismissed: commandMenuDismissed,
    setDismissed: setCommandMenuDismissed,
    syncCursor,
    handleKeyDown,
    popup,
  };
}
