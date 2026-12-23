import type { CoreStateEnvelope } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

import { chatStateOptions, useCoreConnection } from "./app-state-query.js";

/** Small badges show the exact count up to nine, then "9+". */
export function unreadBadgeText(count: number): string {
  return count > 9 ? "9+" : String(count);
}

export function unreadRepliesLabel(count: number): string {
  return `${count} unread ${count === 1 ? "reply" : "replies"}`;
}

export type ChatUnread = {
  /** Finished replies since the chat was last viewed; zero for none or a manual unread mark. */
  count: number;
  needsAttention: boolean;
  working: boolean;
  /** Whether a reply has ever finished, which is what Mark as unread needs. */
  completed: boolean;
};

const NO_UNREAD: ChatUnread = { count: 0, needsAttention: false, working: false, completed: false };

export function useChatUnread(sessionId: string | undefined): ChatUnread {
  const connection = useCoreConnection();
  const select = useCallback((envelope: Extract<CoreStateEnvelope, { section: "chats" }>): ChatUnread => {
    const chat = envelope.state.chats.find((candidate) => candidate.id === sessionId);
    return {
      count: chat?.unreadCount ?? 0,
      needsAttention: chat?.needsAttention ?? false,
      working: sessionId !== undefined && envelope.state.workingSessionIds.includes(sessionId),
      completed: chat?.lastCompletedAt !== undefined,
    };
  }, [sessionId]);
  const { data } = useQuery({ ...chatStateOptions(connection), select });
  return data ?? NO_UNREAD;
}
