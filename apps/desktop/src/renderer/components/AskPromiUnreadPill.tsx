import { unreadBadgeText, unreadRepliesLabel, useChatUnread } from "../chat-unread.js";
import { ComposerChip } from "./ComposerChip.js";

/** Shown by the composer in other chats while Ask Promi has replies waiting. */
export function AskPromiUnreadPill({ sessionId, onOpen }: { sessionId: string | undefined; onOpen(): void }) {
  const { count } = useChatUnread(sessionId);
  if (!sessionId || count === 0) return null;
  const label = `Open Promi · ${unreadRepliesLabel(count)}`;
  return (
    <ComposerChip tone="attention" data-semantic-id="ask-promi-unread-pill"
      data-testid="ask-promi-unread-pill" title={label} aria-label={label} onClick={onOpen}
      trailing={<span aria-hidden="true" className="ask-promi-unread-pill-count">{unreadBadgeText(count)}</span>}>
      <span className="ask-promi-unread-pill-name">Promi</span>
    </ComposerChip>
  );
}
