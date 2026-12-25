import type { TranscriptItem } from "@promi/protocol";
import type { AppInteraction, AppInteractionResponse, ConversationMarker } from "@promi/protocol";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  markBootstrapConversationRender,
  markFirstChatRender,
} from "../chat-open-profiler.js";
import { markMessageSendReactCommit } from "../message-send-profiler.js";
import { captureHistoryAnchor, restoreHistoryAnchor } from "../conversation-scroll.js";
import type { ModelOption } from "../model-options.js";
import {
  conversationTimeline,
  groupMessages,
  latestTurnWindowStart,
  sameMessageGroup,
  unreadDividerGroupId,
  type MessageGroup,
  type ResponseState,
} from "../transcript-groups.js";
import type { ChatRenderMode } from "../chat-render-mode.js";
import { CHAT_RENDER_MODES } from "./chat-render-modes.js";
import { useArrivedLive } from "./TranscriptOpenedAt.js";
import { CompactionMarker } from "./CompactionMarker.js";
import { WorkExpansionTurn } from "./WorkExpansion.js";
import { Message as TranscriptMessage } from "./Message.js";
import { NotificationMessage } from "./NotificationMessage.js";
import { UnreadDivider } from "./UnreadDivider.js";
import type { UnreadDivider as UnreadDividerPosition } from "../unread-divider.js";
import { OlderMessagesLoader } from "./OlderMessagesLoader.js";
import { MessageScrollerItem } from "./ui/message-scroller.js";

const INITIAL_LIVE_TURNS = 20;
const EARLIER_TURN_BATCH = 8;
const EMPTY_UI_INTERACTIONS: readonly Extract<AppInteraction, { kind: "ui" }>[] = [];

/**
 * Maximum turn-window size for `historyGroups`. Clamping `visibleHistoryTurns` to the currently
 * loaded history prevents newly fetched older pages from immediately prepending unanchored rows
 * before `captureHistoryAnchor` runs.
 */
export function availableHistoryTurns(groups: readonly MessageGroup[]): number {
  let turns = groups.length && groups[0]?.kind !== "user" ? 1 : 0;
  for (const group of groups) {
    if (group.kind === "user") turns += 1;
  }
  return turns;
}

/** Narrow inline UI interactions to the single assistant group that owns each tool call. */
export function uiInteractionsForGroup(
  group: MessageGroup,
  interactionsByToolCallId: ReadonlyMap<string, readonly Extract<AppInteraction, { kind: "ui" }>[]>,
): readonly Extract<AppInteraction, { kind: "ui" }>[] {
  if (group.kind !== "assistant" || interactionsByToolCallId.size === 0) {
    return EMPTY_UI_INTERACTIONS;
  }
  let matched: Extract<AppInteraction, { kind: "ui" }>[] | undefined;
  for (const item of group.items) {
    if (item.role !== "assistant") continue;
    for (const part of item.content) {
      if (part.type !== "toolCall") continue;
      const list = interactionsByToolCallId.get(part.toolCallId);
      if (!list) continue;
      if (!matched) matched = [...list];
      else matched.push(...list);
    }
  }
  return matched ?? EMPTY_UI_INTERACTIONS;
}

interface TranscriptTimelineProps {
  sessionId?: string;
  messages: readonly TranscriptItem[];
  historyMessages: readonly TranscriptItem[];
  streaming: boolean;
  renderMode: ChatRenderMode;
  markers: readonly ConversationMarker[];
  models: readonly ModelOption[];
  modelRef?: string;
  branchActionsDisabled: boolean;
  olderControlSlot: HTMLElement | null;
  hasOlderHistory: boolean;
  loadingOlder: boolean;
  olderLoadFailed: boolean;
  historyPageCount: number;
  onLoadOlder?: () => void;
  onRewind(messageId: string): void;
  onCopy(text: string): void;
  onReplay(messageId: string, modelRef: string): void;
  uiInteractions: readonly Extract<AppInteraction, { kind: "ui" }>[];
  onRespond(response: AppInteractionResponse): Promise<void>;
  unreadDivider?: UnreadDividerPosition;
}

export function TranscriptTimeline({
  sessionId,
  messages,
  historyMessages,
  streaming,
  renderMode,
  markers,
  models,
  modelRef,
  branchActionsDisabled,
  olderControlSlot,
  hasOlderHistory,
  loadingOlder,
  olderLoadFailed,
  historyPageCount,
  onLoadOlder,
  onRewind,
  onCopy,
  onReplay,
  uiInteractions,
  onRespond,
  unreadDivider,
}: TranscriptTimelineProps) {
  const [visibleLiveTurns, setVisibleLiveTurns] = useState(INITIAL_LIVE_TURNS);
  const [visibleHistoryTurns, setVisibleHistoryTurns] = useState(0);
  const liveGroups = useMemo(() => groupMessages(messages), [messages]);
  const historyGroups = useMemo(() => groupMessages(historyMessages), [historyMessages]);
  const maxHistoryTurns = useMemo(
    () => availableHistoryTurns(historyGroups),
    [historyGroups],
  );
  const liveStart = latestTurnWindowStart(liveGroups, visibleLiveTurns);
  const historyStart = latestTurnWindowStart(historyGroups, visibleHistoryTurns);
  const hasHiddenLiveGroups = liveStart > 0;
  const hasHiddenHistoryGroups = historyStart > 0;
  const groups = useMemo(() => {
    const history = historyGroups.slice(historyStart);
    const live = liveGroups.slice(liveStart);
    const older = history.at(-1);
    const newer = live[0];
    // A size boundary can split a tool's call and result across history and the live window.
    if (liveStart === 0 && older?.kind === "assistant" && newer?.kind === "assistant") {
      history.pop();
      live[0] = { ...newer, items: [...older.items, ...newer.items], startedAt: older.startedAt };
    }
    return [...history, ...live];
  }, [historyGroups, historyStart, liveGroups, liveStart]);
  const timeline = useMemo(() => {
    const entries = conversationTimeline(groups, markers);
    const firstGroupTimestamp = entries.find((entry) => entry.kind === "group")?.timestamp;
    if (firstGroupTimestamp === undefined) return entries;
    return entries.filter(
      (entry) => entry.kind === "group" || entry.timestamp >= firstGroupTimestamp,
    );
  }, [groups, markers]);
  const interactionsByToolCallId = useMemo(() => {
    const index = new Map<string, Extract<AppInteraction, { kind: "ui" }>[]>();
    for (const interaction of uiInteractions) {
      if (!interaction.toolCallId) continue;
      const existing = index.get(interaction.toolCallId);
      if (existing) existing.push(interaction);
      else index.set(interaction.toolCallId, [interaction]);
    }
    return index;
  }, [uiInteractions]);
  const unreadDividerBefore = useMemo(
    () => unreadDivider && unreadDividerGroupId(groups, unreadDivider.firstUnreadAt),
    [groups, unreadDivider],
  );
  const PendingResponse = CHAT_RENDER_MODES[renderMode].PendingResponse;
  const awaitingResponse = streaming && liveGroups.at(-1)?.kind === "user";
  const firstUserGroupId = groups.find((group) => group.kind === "user")?.id;
  const lastGroupId = liveGroups.at(-1)?.id ?? groups.at(-1)?.id;
  const replayMessageIds = useMemo(() => {
    const result = new Map<string, string>();
    let latestUserId: string | undefined;
    for (const group of groups) {
      if (group.kind === "user") latestUserId = group.id;
      else if (group.kind === "assistant" && latestUserId) result.set(group.id, latestUserId);
    }
    return result;
  }, [groups]);
  const anchor = useRef<ReturnType<typeof captureHistoryAnchor>>(undefined);
  const revealFetchedBatchRef = useRef(false);
  const revealOlder = () => {
    const viewport = olderControlSlot?.parentElement;
    if (!viewport) return;
    if (hasHiddenLiveGroups || hasHiddenHistoryGroups) {
      anchor.current = captureHistoryAnchor(viewport);
      if (hasHiddenLiveGroups) setVisibleLiveTurns((current) => current + EARLIER_TURN_BATCH);
      else {
        setVisibleHistoryTurns((current) =>
          Math.min(maxHistoryTurns, current + EARLIER_TURN_BATCH),
        );
      }
    } else if (hasOlderHistory) {
      revealFetchedBatchRef.current = true;
      onLoadOlder?.();
    }
  };
  // When an older history page arrives after the user scrolled to the top (including the very
  // first page), capture the viewport anchor right before revealing it so scrollTop stays steady.
  useLayoutEffect(() => {
    if (!revealFetchedBatchRef.current) return;
    if (hasHiddenHistoryGroups) {
      const viewport = olderControlSlot?.parentElement;
      revealFetchedBatchRef.current = false;
      if (viewport) anchor.current = captureHistoryAnchor(viewport);
      setVisibleHistoryTurns((current) =>
        Math.min(maxHistoryTurns, current + EARLIER_TURN_BATCH),
      );
      return;
    }
    if (!loadingOlder && historyPageCount > 0) {
      revealFetchedBatchRef.current = false;
    }
  }, [hasHiddenHistoryGroups, historyGroups.length, historyPageCount, loadingOlder, maxHistoryTurns, olderControlSlot]);
  useLayoutEffect(() => {
    const viewport = olderControlSlot?.parentElement;
    if (viewport) restoreHistoryAnchor(viewport, anchor.current);
    anchor.current = undefined;
  }, [olderControlSlot, visibleHistoryTurns, visibleLiveTurns]);

  // Depend on identities: an attached snapshot often has the same counts as the trajectory preview.
  useEffect(() => {
    const transcriptItems = messages.length + historyMessages.length;
    markBootstrapConversationRender(sessionId, transcriptItems);
    markFirstChatRender(sessionId, transcriptItems, groups.length);
  }, [groups, historyMessages.length, messages, sessionId]);

  useLayoutEffect(() => {
    markMessageSendReactCommit(sessionId, messages);
  }, [messages, sessionId]);

  return (
    <>
      <OlderMessagesLoader
        slot={olderControlSlot}
        loading={loadingOlder}
        failed={olderLoadFailed}
        hasLocal={hasHiddenLiveGroups || hasHiddenHistoryGroups}
        canFetch={hasOlderHistory && Boolean(onLoadOlder)}
        progress={visibleLiveTurns + visibleHistoryTurns + historyPageCount}
        onRequest={revealOlder}
      />
      {timeline.flatMap((entry) => [
        unreadDivider && entry.kind === "group" && entry.group.id === unreadDividerBefore
          ? <UnreadDivider key="unread-divider" count={unreadDivider.count} />
          : null,
        entry.kind === "marker" ? (
          <MessageScrollerItem key={entry.id} messageId={`marker-${entry.id}`}>
            <CompactionMarker sessionId={sessionId} marker={entry.marker} />
          </MessageScrollerItem>
        ) : (
          <TranscriptGroup
            key={entry.id}
            group={entry.group}
            sessionId={sessionId}
            responseState={
              streaming && entry.group.id === lastGroupId
                ? "active"
                : entry.group.id === lastGroupId
                  ? "latest"
                  : "historical"
            }
            renderMode={renderMode}
            spaced={entry.group.kind === "user" && entry.group.id !== firstUserGroupId}
            replayMessageId={replayMessageIds.get(entry.group.id)}
            models={models}
            modelRef={modelRef}
            branchActionsDisabled={branchActionsDisabled}
            onRewind={onRewind}
            onCopy={onCopy}
            onReplay={onReplay}
            uiInteractions={uiInteractionsForGroup(entry.group, interactionsByToolCallId)}
            onRespond={onRespond}
          />
        ),
      ])}
      {PendingResponse && awaitingResponse ? (
        <MessageScrollerItem messageId="pending-response">
          <PendingResponse />
        </MessageScrollerItem>
      ) : null}
    </>
  );
}

function sameUiInteractions(
  left: readonly Extract<AppInteraction, { kind: "ui" }>[],
  right: readonly Extract<AppInteraction, { kind: "ui" }>[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

const TranscriptGroup = memo(
  function TranscriptGroup({
    group,
    sessionId,
    responseState,
    renderMode,
    spaced,
    replayMessageId,
    models,
    modelRef,
    branchActionsDisabled,
    onRewind,
    onCopy,
    onReplay,
    uiInteractions,
    onRespond,
  }: {
    group: MessageGroup;
    sessionId?: string;
    responseState: ResponseState;
    renderMode: ChatRenderMode;
    spaced: boolean;
    replayMessageId?: string;
    models: readonly ModelOption[];
    modelRef?: string;
    branchActionsDisabled: boolean;
    onRewind(messageId: string): void;
    onCopy(text: string): void;
    onReplay(messageId: string, modelRef: string): void;
    uiInteractions: readonly Extract<AppInteraction, { kind: "ui" }>[];
    onRespond(response: AppInteractionResponse): Promise<void>;
  }) {
    const mode = CHAT_RENDER_MODES[renderMode];
    const AssistantTurn = mode.AssistantTurn;
    const userArrivedLive = useArrivedLive(group.kind === "user" ? group.message.timestamp : 0);
    const className = [
      spaced ? "user-turn-spaced" : undefined,
      mode.animatesArrivals && userArrivedLive ? "arriving" : undefined,
    ].filter(Boolean).join(" ") || undefined;
    // Historical rows are not automatic scroll targets. GenerationScrollController
    // owns intentional jumps; the viewport handles bottom-following and prepends.
    return (
      <MessageScrollerItem
        messageId={group.id}
        scrollAnchor={false}
        className={className}
      >
        {group.kind === "assistant" ? (
          <WorkExpansionTurn latest={responseState !== "historical"}>
            <AssistantTurn
              sessionId={sessionId}
              items={group.items}
              responseState={responseState}
              startedAt={group.startedAt}
              replayMessageId={replayMessageId}
              models={models}
              modelRef={modelRef}
              branchActionsDisabled={branchActionsDisabled}
              onCopy={onCopy}
              onReplay={onReplay}
              uiInteractions={uiInteractions}
              onRespond={onRespond}
            />
          </WorkExpansionTurn>
        ) : group.kind === "notification" ? (
          <NotificationMessage notification={group.message} currentChatId={sessionId} />
        ) : (
          <TranscriptMessage
            message={group.message}
            branchActionsDisabled={branchActionsDisabled}
            onRewind={onRewind}
          />
        )}
      </MessageScrollerItem>
    );
  },
  (previous, next) => {
    if (!sameMessageGroup(previous.group, next.group)) return false;
    if (next.group.kind === "notification") {
      return previous.sessionId === next.sessionId;
    }
    if (next.group.kind === "user") {
      return (
        previous.renderMode === next.renderMode &&
        previous.spaced === next.spaced &&
        previous.branchActionsDisabled === next.branchActionsDisabled &&
        previous.onRewind === next.onRewind
      );
    }
    return (
      previous.sessionId === next.sessionId &&
      previous.responseState === next.responseState &&
      previous.renderMode === next.renderMode &&
      previous.replayMessageId === next.replayMessageId &&
      previous.models === next.models &&
      previous.modelRef === next.modelRef &&
      previous.branchActionsDisabled === next.branchActionsDisabled &&
      previous.onCopy === next.onCopy &&
      previous.onReplay === next.onReplay &&
      sameUiInteractions(previous.uiInteractions, next.uiInteractions) &&
      previous.onRespond === next.onRespond
    );
  },
);
