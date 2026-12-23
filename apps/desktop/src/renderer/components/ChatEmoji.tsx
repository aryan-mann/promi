import type { ChatMetadata } from "@promi/protocol";

/** Decorative emoji shown before a chat title; screen readers keep reading the title alone. */
export function ChatEmoji({ chat }: { chat: Pick<ChatMetadata, "emoji"> | undefined }) {
  const value = chat?.emoji?.value;
  return value ? <span className="chat-emoji" aria-hidden="true">{value}</span> : null;
}
