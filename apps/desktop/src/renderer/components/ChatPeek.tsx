import { PreviewCard } from "@base-ui/react/preview-card";
import type { ChatMetadata, CoreStateEnvelope } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Clock3, MessageSquare, Timer } from "lucide-react";
import { motion } from "motion/react";
import { type ReactElement, useEffect, useState } from "react";

import { activityStateOptions, chatStateOptions, useCoreConnection } from "../app-state-query.js";
import { isBackground } from "../chat-organization.js";
import { recentChatAvatar } from "./recent-chat-rail.js";
import { AgentMark } from "./AgentMark.js";

type Activity = Extract<CoreStateEnvelope, { section: "activity" }>["state"];

/** Only this chat's slice of the live activity resource; no transcript is fetched for a peek. */
function selectChatActivity(chatId: string) {
  return (envelope: Extract<CoreStateEnvelope, { section: "activity" }>) => {
    const state: Activity = envelope.state;
    return {
      operation: state.operations.find((operation) => operation.sessionId === chatId),
      waiting: state.interactions.some((interaction) => interaction.sessionId === chatId),
      context: state.contextUsage[chatId],
      cost: state.inferenceUsage[chatId]?.costUsd,
      deferred: state.deferredWaits[chatId],
    };
  };
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function ago(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/** The peek card body: what this chat is doing right now, at a glance. */
export function ChatPeekCard({ chat }: { chat: ChatMetadata }) {
  const connection = useCoreConnection();
  const { data: activity } = useQuery({ ...activityStateOptions(connection), select: selectChatActivity(chat.id) });
  const { data: working = false } = useQuery({
    ...chatStateOptions(connection),
    select: (envelope: Extract<CoreStateEnvelope, { section: "chats" }>) => envelope.state.workingSessionIds.includes(chat.id),
  });
  const background = isBackground(chat);
  const now = useNow(!background && (working || Boolean(activity?.operation) || Boolean(activity?.deferred)));
  const status = activity?.waiting ? "waiting" : background ? "background" : working ? "working" : chat.needsAttention ? "attention" : "idle";
  const percent = activity?.context?.percent ?? null;

  return <div className="chat-peek" data-status={status} data-semantic-id="chat-peek">
    <div className="chat-peek-head">
      <span className="chat-peek-avatar" aria-hidden="true">{recentChatAvatar(chat)}</span>
      <div className="chat-peek-title">
        <strong>{chat.title}</strong>
        <span className="chat-peek-status">
          {chat.surface ? <>Linked via <bdi>{chat.surface.provider}</bdi></>
            : status === "working" ? <><AgentMark state="working" size={14} />Working</>
            : status === "waiting" ? <><Clock3 aria-hidden="true" />Waiting for you</>
            : status === "background" ? "Background thread"
            : status === "attention" ? <><CircleAlert aria-hidden="true" />New reply{chat.unreadCount && chat.unreadCount > 1 ? `s · ${chat.unreadCount}` : ""}</>
            : <>Last message {ago(now - chat.lastMessageAt)} ago</>}
        </span>
      </div>
    </div>

    {!background && activity?.operation ? <motion.div className="chat-peek-now" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}>
      <span className="chat-peek-pulse" aria-hidden="true" />
      <span className="chat-peek-now-label">{activity.operation.label}</span>
      <span className="chat-peek-now-time">{ago(now - activity.operation.startedAt)}</span>
    </motion.div> : null}

    {chat.description ? <p className="chat-peek-description">{chat.description}</p> : null}

    {chat.messageCount > 0 || (!background && activity?.deferred) || activity?.cost || percent !== null ? <div className="chat-peek-meta">
      {chat.messageCount > 0 ? <span><MessageSquare aria-hidden="true" />{chat.messageCount}</span> : null}
      {!background && activity?.deferred ? <span><Timer aria-hidden="true" />Back in {ago(activity.deferred.nextDueAt - now)}</span> : null}
      {activity?.cost ? <span>${activity.cost.toFixed(2)}</span> : null}
      {percent !== null ? <span className="chat-peek-context" title={`${Math.round(percent)}% of context used`}>
        <span className="chat-peek-context-bar"><motion.span initial={{ width: 0 }} animate={{ width: `${Math.min(100, percent)}%` }}
          transition={{ duration: 0.5, ease: [0.32, 0.72, 0, 1] }} /></span>
        {Math.round(percent)}%
      </span> : null}
    </div> : null}
  </div>;
}

/** Hover (or focus) a chat anywhere to peek at it without opening it. */
export function ChatPeek({ chat, children, side = "right", delay = 350 }: {
  chat: ChatMetadata;
  children: ReactElement;
  side?: "right" | "left" | "top" | "bottom";
  delay?: number;
}) {
  return <PreviewCard.Root>
    <PreviewCard.Trigger delay={delay} closeDelay={120} render={children} />
    <PreviewCard.Portal>
      <PreviewCard.Positioner side={side} sideOffset={10} align="start" className="chat-peek-positioner">
        <PreviewCard.Popup className="chat-peek-popup">
          <ChatPeekCard chat={chat} />
        </PreviewCard.Popup>
      </PreviewCard.Positioner>
    </PreviewCard.Portal>
  </PreviewCard.Root>;
}
