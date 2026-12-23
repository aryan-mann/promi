import type { CoreStateEnvelope } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { Mail } from "lucide-react";
import { useCallback } from "react";

import { activityStateOptions, useCoreConnection } from "../app-state-query.js";
import { unreadBadgeText, unreadRepliesLabel, useChatUnread } from "../chat-unread.js";
import { chatPresentationStatus } from "../project-navigation.js";
import { useCloseMobileSidebar } from "./Sidebar.js";
import { Button } from "./ui/button.js";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "./ui/context-menu.js";
import { Promi } from "./Promi.js";

const STATUS_LABEL = { idle: "Idle", working: "Working", attention: "Needs attention" } as const;

/**
 * Activity is expressed by the border, with a still mascot whenever idle.
 * Unread replies add a count beside the label, or a dot for an unread mark
 * without new replies.
 */
export function AskPromiButton({ sessionId, active, disabled, onOpen, onMarkUnread }: {
  sessionId: string | undefined;
  active: boolean;
  disabled: boolean;
  onOpen: () => void;
  onMarkUnread: (sessionId: string) => void;
}) {
  const connection = useCoreConnection();
  const closeMobileSidebar = useCloseMobileSidebar();
  const chat = useChatUnread(sessionId);
  const selectActivity = useCallback((envelope: Extract<CoreStateEnvelope, { section: "activity" }>) => ({
    waitingForUser: envelope.state.interactions.some((interaction) => interaction.sessionId === sessionId),
    operation: envelope.state.operations.find((operation) => operation.sessionId === sessionId),
  }), [sessionId]);
  const { data: activity } = useQuery({ ...activityStateOptions(connection), select: selectActivity });
  const waitingForUser = activity?.waitingForUser ?? false;
  const status = chatPresentationStatus({
    working: Boolean(chat.working || activity?.operation),
    waitingForUser,
    needsAttention: chat.needsAttention,
  }) ?? "idle";
  // Replies arriving while Ask Promi is open are already being read.
  const unread = disabled ? 0 : active ? 0 : chat.count;
  const dot = !disabled && chat.count === 0 && chat.needsAttention;
  const statusLabel = disabled ? "Unavailable"
    : status === "working" && activity?.operation ? activity.operation.label
    : unread > 0 && status === "attention" ? undefined
    : STATUS_LABEL[status];
  const label = ["Promi", statusLabel, unread > 0 ? unreadRepliesLabel(unread) : undefined]
    .filter((part) => part !== undefined).join(" · ");
  return (
    <ContextMenu>
      <ContextMenuTrigger render={
        <Button unstyled type="button" className="ask-promi" data-semantic-id="ask-promi-navigation"
          data-testid="ask-promi-navigation" data-selected={active} data-status={status} aria-current={active ? "page" : undefined} disabled={disabled}
          title={label}
          aria-label={label}
          onClick={() => { closeMobileSidebar(); onOpen(); }} />
      }>
        <span className="ask-promi-label">Promi</span>
        {unread > 0
          ? <span className="ask-promi-unread" data-semantic-id="ask-promi-unread" data-testid="ask-promi-unread" aria-hidden="true">{unreadBadgeText(unread)}</span>
          : dot ? <span className="ask-promi-unread" data-kind="dot" data-semantic-id="ask-promi-unread" data-testid="ask-promi-unread" aria-hidden="true" /> : null}
        <Promi mode={disabled ? "idle" : waitingForUser ? "waiting" : status === "working" ? "reviewing" : "idle"} size={48} />
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem disabled={!sessionId || disabled || chat.needsAttention || !chat.completed}
          onClick={() => { if (sessionId) onMarkUnread(sessionId); }}><Mail />Mark as unread</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
