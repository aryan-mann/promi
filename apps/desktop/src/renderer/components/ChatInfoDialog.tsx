import { fetchChatDetails } from "@promi/client";
import { MAX_CHAT_EMOJI_CODE_UNITS, MAX_CHAT_INFO_HISTORY, normalizeChatEmoji } from "@promi/protocol";
import type {
  ChatDetails,
  ChatMetadata,
  CoreConnection,
} from "@promi/protocol";
import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { ChatEmoji } from "./ChatEmoji.js";
import { ChatSecuritySection } from "./SecuritySettings.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Check, Copy } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog.js";

export function chatDetailsOptions(
  connection: CoreConnection | undefined,
  sessionId: string | undefined,
  open: boolean,
) {
  return queryOptions({
    queryKey: [
      "core",
      connection?.httpOrigin ?? "pending",
      "chat-details",
      sessionId ?? "pending",
    ] as const,
    queryFn: connection && sessionId && open
      ? ({ signal }) => fetchChatDetails(connection, sessionId, signal)
      : skipToken,
    staleTime: 0,
  });
}

export function ChatInfoDialog({
  chat,
  fallbackTitle,
  titleOverride,
  onEmojiChange,
}: {
  chat: ChatMetadata | undefined;
  fallbackTitle: string;
  /** Fixed display title, such as a project chat that always shows its project's name. */
  titleOverride?: string;
  /** Omitted for chats whose emoji cannot be edited, such as Main Chat. */
  onEmojiChange?: (emoji: string | null) => void;
}) {
  const connection = useCoreConnection();
  const [open, setOpen] = useState(false);
  const details = useQuery(chatDetailsOptions(connection, chat?.id, open));
  const current = details.data ?? chat;
  const headingTitle = titleOverride ?? chat?.title ?? fallbackTitle;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className="chat-heading"
        data-semantic-id="chat-info-trigger"
        disabled={!chat || !connection}
        title={chat ? "Show chat details" : undefined}
        aria-label={chat ? `Show details for ${headingTitle}` : undefined}
      >
        <h2>
          {titleOverride ? null : <ChatEmoji chat={chat} />}
          {headingTitle}
        </h2>
      </DialogTrigger>
      <DialogContent
        className="chat-info-dialog sm:max-w-2xl"
        data-semantic-id="chat-info-dialog"
      >
        <DialogTitle>
          {titleOverride ? null : <ChatEmoji chat={current} />}
          {titleOverride ?? current?.title ?? fallbackTitle}
        </DialogTitle>
        <DialogDescription className="chat-info-description">
          {current?.description || "No description has been added yet."}
        </DialogDescription>
        {chat && onEmojiChange ? (
          <ChatEmojiField chat={chat} onChange={onEmojiChange} />
        ) : null}
        {details.isPending ? (
          <p className="placeholder">Loading chat details…</p>
        ) : details.error ? (
          <p className="plugin-error">
            {details.error instanceof Error
              ? details.error.message
              : "Could not load chat details."}
          </p>
        ) : details.data ? (
          <ChatInfoContent details={details.data} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ChatEmojiField({
  chat,
  onChange,
}: {
  chat: ChatMetadata;
  onChange: (emoji: string | null) => void;
}) {
  const saved = chat.emoji?.value ?? "";
  const [draft, setDraft] = useState(saved);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setDraft(saved);
    setInvalid(false);
  }, [saved]);

  const commit = (value: string): void => {
    if (value.trim() === "") {
      setInvalid(false);
      setDraft("");
      if (saved) onChange(null);
      return;
    }
    const emoji = normalizeChatEmoji(value);
    if (!emoji) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(emoji);
    if (emoji !== saved) onChange(emoji);
  };

  return (
    <form
      className="chat-emoji-field"
      data-semantic-id="chat-emoji-field"
      onSubmit={(event) => {
        event.preventDefault();
        commit(draft);
      }}
    >
      <label htmlFor="chat-emoji-input">Emoji</label>
      <Input
        id="chat-emoji-input"
        value={draft}
        maxLength={MAX_CHAT_EMOJI_CODE_UNITS}
        placeholder="—"
        aria-invalid={invalid}
        aria-describedby="chat-emoji-hint"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onBlur={() => commit(draft)}
      />
      {saved ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => commit("")}>
          Remove
        </Button>
      ) : null}
      {invalid ? <p id="chat-emoji-hint" className="chat-emoji-hint invalid">Use a single character or emoji.</p>
        : <span id="chat-emoji-hint" className="chat-emoji-hint">{chat.emoji?.setBy === "model" ? "Picked by Promi" : ""}</span>}
    </form>
  );
}

function ChatInfoContent({ details }: { details: ChatDetails }) {
  const history = [...details.infoHistory].reverse();
  return (
    <div className="chat-info-content">
      <div className="chat-info-meta" data-semantic-id="chat-info-facts">
        <span>Started {formatTimestamp(details.createdAt)}</span>
        {details.surface ? <span>Linked via <bdi>{details.surface.provider}</bdi></span>
          : <span>Last message {formatTimestamp(details.lastMessageAt)}</span>}
        {details.archived ? <span className="chat-info-archived">Archived</span> : null}
        <CopyIdButton id={details.id} />
      </div>

      {details.surface ? null : <ChatSecuritySection chatId={details.id} />}

      <section className="chat-info-history" aria-labelledby="chat-info-history-title">
        <h3 id="chat-info-history-title">Title and description history</h3>
        {history.length > 0 ? (
          <ol>
            {history.map((info, index) => (
              <li key={`${String(info.createdAt)}:${String(history.length - index)}`}>
                <div>
                  <strong>{info.title}</strong>
                  {index === 0 ? <span className="chat-info-current">Current</span> : null}
                  <time dateTime={new Date(info.createdAt).toISOString()}>
                    {formatTimestamp(info.createdAt)}
                  </time>
                </div>
                {info.description ? <p>{info.description}</p> : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="placeholder">No title history has been recorded yet.</p>
        )}
        {details.infoHistoryTruncated ? (
          <p className="chat-info-truncated">
            Showing the {MAX_CHAT_INFO_HISTORY.toLocaleString()} most recent changes.
          </p>
        ) : null}
      </section>
    </div>
  );
}

/** The ID is for bug reports and links, so it's a copy action, not something to read. */
function CopyIdButton({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className="chat-info-copy-id" title={id} onClick={() => {
    void navigator.clipboard?.writeText(id).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); });
  }}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? "Copied" : "Copy chat ID"}</button>;
}

function formatTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(timestamp);
}
