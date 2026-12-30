import "./mentions.css";
import { completeComposerSuggestion, getComposerAutocomplete, listCommandCompletions, listComposerSuggestions } from "@promi/client";
import type { AppCommand, AppCommandCompletion, ComposerSuggestionItem, CoreConnection } from "@promi/protocol";
import { skipToken, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { ComposerSubmitMode } from "../../composer-submit.js";
import { usePluginReferences } from "../plugin-references.js";
import { FileText, Folder, MessagesSquare, Network, Quote, AtSign, ChevronRight } from "lucide-react";
import { MAX_PICKS, matchingPick, savePick } from "../../picking/picks.js";
import { contextMention, latestReply, type ContextItem, type ReplyExcerpt } from "./context-mentions.js";
import { useContextMentions } from "./use-context-mentions.js";
import { insertReference, referenceMentions, replaceMention } from "./reference-mentions.js";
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
  const [reply, setReply] = useState<ReplyExcerpt>();
  // Keep the chosen row, not its index: folder listings may finish under a moving cursor.
  const [highlight, setHighlight] = useState<{ text: string; cursor?: number; value: string }>();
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
    if (nextCursor === undefined) {
      setReply(undefined);
      setHighlight(undefined);
    }
    if (cursorRef.current === undefined && nextCursor !== undefined && sessionId && contextMention(nextText, nextCursor)) {
      setReply(latestReply(sessionId));
    }
    cursorRef.current = nextCursor;
    setCursor(nextCursor);
  }, [commands, sessionId]);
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
  const context = sessionId && cursor !== undefined && !commandMenuDismissed && !disabled && commandQuery === undefined && argumentQuery === undefined
    ? contextMention(text, cursor) : undefined;
  const local = useContextMentions(connection, sessionId, context, reply);
  const referenceItems = references.size && context && !context.scope && cursor !== undefined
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
  const mentionItems: (ComposerSuggestionItem | ContextItem | typeof referenceItems[number])[] = [...local.items, ...referenceItems, ...remoteItems];
  const mentionMenuOpen =
    !slashMenuOpen && (mentionItems.length > 0 || Boolean(context)) && !commandMenuDismissed && !disabled;
  const sameQuery = highlight?.text === text && highlight.cursor === cursor;
  const extending = highlight?.cursor !== undefined && context?.scope === "quote" &&
    highlight.text[highlight.cursor - 1] === "…" && text.startsWith(highlight.text.slice(0, highlight.cursor));
  const selectedMention = ((sameQuery || extending) && highlight
    ? mentionItems.find(item => item.value === highlight.value) : undefined) ?? mentionItems[0];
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

  // Put the caret back before the next input event. A frame callback can fire partway
  // through typing the end of a quote, or after the person has moved on to another draft.
  const completion = useRef<{ text: string; cursor: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const next = completion.current;
    completion.current = undefined;
    if (!next || next.text !== text) return;
    textarea.current?.focus({ preventScroll: true });
    textarea.current?.setSelectionRange(next.cursor, next.cursor);
  }, [text, textarea]);
  const applyMention = (completed: { text: string; cursor: number }): void => {
    completion.current = completed;
    updateDraftText(completed.text);
    syncCursor(completed.text, completed.cursor);
  };

  const chooseMention = (item: typeof mentionItems[number], tab = false): void => {
    if (cursor === undefined || textRef.current !== text || textarea.current?.selectionStart !== cursor || textarea.current.selectionEnd !== cursor) return;
    if ("kind" in item) {
      if (!context || !sessionId) return;
      const { start } = context;
      if (item.kind === "scope" || item.kind === "folder") {
        applyMention(replaceMention(text, start, cursor, item.prefix, true));
      } else if (item.kind === "quote") {
        if (tab && item.extend) {
          const next = replaceMention(text, start, cursor, item.extend, true);
          setHighlight({ ...next, value: item.value });
          applyMention(next);
          return;
        }
        if (!matchingPick(sessionId, item.source, item.excerpt) && !savePick(sessionId, {
          ...item.excerpt, source: item.source, id: crypto.randomUUID(), comment: "",
        }, false)) {
          toast.add({ title: `You can attach up to ${MAX_PICKS} picks. Remove one first.`, type: "error" });
          return;
        }
        setCommandMenuDismissed(true);
        applyMention(replaceMention(text, start, cursor, ""));
      } else {
        setCommandMenuDismissed(true);
        const link = item.kind === "coordinator" ? { ...item, label: `${item.label} coordinator` } : item;
        applyMention(insertReference(text, start, cursor, link));
      }
      return;
    }
    if ("reference" in item) {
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
      if (textRef.current !== request.text || textarea.current?.selectionStart !== request.cursor || textarea.current.selectionEnd !== request.cursor) return;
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
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (completionMenuOpen && event.key === "Escape") {
      event.preventDefault();
      setCommandMenuDismissed(true);
      return;
    }
    if (mentionMenuOpen) {
      if (event.shiftKey && event.key === "Tab") return;
      if (!selectedMention) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          if (!local.status && !context?.scope) void submit(event.altKey ? "queue" : "default");
        }
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        const index = mentionItems.indexOf(selectedMention);
        const next = mentionItems[(index + direction + mentionItems.length) % mentionItems.length];
        if (next) setHighlight({ text, cursor, value: next.value });
        return;
      }
      if ((event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) && selectedMention) {
        event.preventDefault();
        chooseMention(selectedMention, event.key === "Tab");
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
      className={`composer-command-popover${mentionMenuOpen ? " composer-reference-menu" : ""}`}
      initialFocus={false}
    >
      <Command
        shouldFilter={false}
        value={mentionMenuOpen
          ? selectedMention?.value ?? ""
          : argumentMenuOpen ? selectedArgument?.value ?? "" : selectedCommand?.name ?? ""}
        onValueChange={(value) => {
          if (mentionMenuOpen) {
            setHighlight({ text, cursor, value });
            return;
          }
          const index = argumentMenuOpen
              ? argumentCompletions.findIndex((completion) => completion.value === value)
              : matchingCommands.findIndex((command) => command.name === value);
          if (index >= 0) setSelectedCommandIndex(index);
        }}
      >
        <ComposerCommandList>
          <CommandEmpty>
            {mentionMenuOpen ? local.status ?? "No matches. Esc to close." : argumentMenuOpen ? "No matching options." : "No matching commands."}
          </CommandEmpty>
          {mentionMenuOpen ? (
            <CommandGroup heading={context?.scope === "quote" ? "Last reply" : context?.scope === "file" ? "Files" : context?.scope === "chat" ? "Chats" : "References"}>
              {mentionItems.map((item) => (
                <CommandItem
                  key={item.value}
                  value={item.value}
                  keywords={[item.label, item.description ?? ""]}
                  onMouseDown={event => event.preventDefault()}
                  onSelect={() => chooseMention(item)}
                >
                  <MentionRow item={item} />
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
          {mentionMenuOpen && mentionItems.length > 0 && local.status && <div className="mention-status" role="status">{local.status}</div>}
          {mentionMenuOpen && <div className="sr-only" role="status" aria-atomic="true">
            {selectedMention ? `${selectedMention.label}, ${selectedMention.description ?? ""}, ${mentionItems.indexOf(selectedMention) + 1} of ${mentionItems.length}` : local.status ?? "No matches"}
          </div>}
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

function MentionRow({ item }: { item: ContextItem | ComposerSuggestionItem }) {
  const kind = "kind" in item ? item.kind === "scope" ? item.value : item.kind : "plugin";
  const Icon = kind === "folder" ? Folder : kind === "file" ? FileText : kind === "coordinator" ? Network
    : kind === "chat" ? MessagesSquare : kind === "quote" ? Quote : AtSign;
  return <div className="mention-row" data-semantic-id="composer-reference" title={item.description}>
    <Icon aria-hidden="true" />
    <span>{item.label}</span>
    <small dir={kind === "folder" || kind === "file" ? "rtl" : undefined}><bdi>{item.description}</bdi></small>
    {"prefix" in item && <ChevronRight aria-hidden="true" />}
  </div>;
}
