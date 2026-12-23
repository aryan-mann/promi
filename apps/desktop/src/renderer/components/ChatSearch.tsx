import { searchChats } from "@promi/client";
import type { ChatSearchResult, CoreConnection } from "@promi/protocol";
import { queryOptions, skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";

import { chatSearchKey, useCoreConnection } from "../app-state-query.js";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "./ui/command.js";

interface ChatSearchProps {
  readonly onOpenChat: (result: ChatSearchResult) => void;
}

/**
 * Search visible conversation text and open the selected chat. Lives inline in the left island's
 * Search panel, which mounts it when opened, so the field takes focus straight away.
 */
export function ChatSearch({ onOpenChat }: ChatSearchProps) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(input.trim()), 150);
    return () => window.clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    // Relative day filters may cross a cutoff even when no chat revision has changed.
    if (connection) void queryClient.invalidateQueries({ queryKey: chatSearchKey(connection) });
  }, [connection, queryClient]);

  const search = useQuery(chatSearchOptions(connection, query));
  const results = search.data ?? [];
  const waiting = input.trim() !== query || search.isFetching;

  return (
        <Command shouldFilter={false} className="chat-search-panel" data-semantic-id="chat-search">
          <CommandInput
            autoFocus
            value={input}
            onValueChange={setInput}
            placeholder="Search chats..."
          />
          <div className="chat-search-chips" role="group" aria-label="Search filters">
            {SEARCH_FILTERS.map((filter) => {
              const active = input.split(/\s+/).includes(filter.token);
              return <button key={filter.token} type="button" className="chat-search-chip" aria-pressed={active}
                onClick={() => setInput(toggleToken(input, filter.token))}>{filter.label}</button>;
            })}
            {waiting && input.trim() ? <span className="chat-search-spinner" aria-hidden="true"><span /><span /><span /></span> : null}
          </div>
          <CommandList>
            <CommandEmpty>
              {!input.trim()
                ? "Type to search your chats."
                : search.isError
                  ? "Couldn't search chats. Try again."
                : waiting
                  ? "Searching..."
                  : "No matching chats."}
            </CommandEmpty>
            {results.length > 0 ? (
              <CommandGroup heading="Chats">
                {results.map((result, index) => (
                  <CommandItem
                    style={{ "--stagger": `${Math.min(index, 8) * 22}ms` } as CSSProperties}
                    className="chat-search-item"
                    key={result.chatId}
                    value={result.chatId}
                    onSelect={() => onOpenChat(result)}
                  >
                    <MessageSquare />
                    <span className="chat-search-result">
                      <span className="chat-search-title"><Highlight text={result.title} query={query} /></span>
                      {result.snippet ? (
                        <span className="chat-search-snippet"><Highlight text={result.snippet} query={query} /></span>
                      ) : null}
                    </span>
                    {result.archived ? (
                      <CommandShortcut>Archived</CommandShortcut>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
          <div className="chat-search-footer" aria-hidden="true">
            <span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>esc</kbd> close</span>
          </div>
        </Command>
  );
}

function chatSearchOptions(
  connection: CoreConnection | undefined,
  query: string,
) {
  return queryOptions({
    queryKey: connection
      ? [...chatSearchKey(connection), query] as const
      : ["chat-search", "pending", query] as const,
    queryFn: connection && query ? () => searchChats(connection, query) : skipToken,
    retry: 1,
  });
}

const SEARCH_FILTERS = [
  { token: "-archive", label: "Hide archived" },
  { token: "+2days", label: "Last 2 days" },
  { token: "+7days", label: "Last week" },
  { token: "-2days", label: "Older" },
] as const;

/** Add or remove one filter token without disturbing the rest of the query. */
function toggleToken(input: string, token: string): string {
  const parts = input.split(/\s+/).filter(Boolean);
  const next = parts.includes(token) ? parts.filter((part) => part !== token) : [...parts, token];
  return next.join(" ") + (next.length ? " " : "");
}

/** Marks the words you searched for inside a result. */
function Highlight({ text, query }: { text: string; query: string }) {
  const terms = query.split(/\s+/).filter((term) => term && !/^[+-]/.test(term)).map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (terms.length === 0) return <>{text}</>;
  const pattern = new RegExp(`(${terms.join("|")})`, "gi");
  return <>{text.split(pattern).map((part, index) => index % 2 === 1 ? <mark key={index}>{part}</mark> : part)}</>;
}
