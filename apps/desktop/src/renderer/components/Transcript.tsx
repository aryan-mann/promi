import type { SessionPhase, TranscriptItem } from "@promi/protocol";
import { AgentMark } from "./AgentMark.js";
import type {
  AppInteraction,
  AppInteractionResponse,
  ConversationMarker,
  InterruptibleOperation,
} from "@promi/protocol";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";

import { markFirstChatRender } from "../chat-open-profiler.js";
import { findUiQuestionsInput } from "../inline-ui.js";
import {
  generationScrollAction,
  movedUpDuringGeneration,
} from "../conversation-scroll.js";
import type { ModelOption } from "../model-options.js";
import type { ChatRenderMode } from "../chat-render-mode.js";
import { uiActivityTitle } from "../tool-presentation.js";
import { ChatImageSession } from "./ChatImage.js";
import { Interaction } from "./Interaction.js";
import { CHAT_RENDER_MODES } from "./chat-render-modes.js";
import { outstandingRebuild, RebuildProgress } from "./RebuildProgress.js";
import { Operation } from "./Operation.js";
import { TranscriptOpenedAtProvider } from "./TranscriptOpenedAt.js";
import { TranscriptTimeline } from "./TranscriptTimeline.js";
import type { UnreadDivider } from "../unread-divider.js";
import { UiQuestionInteraction } from "./UiQuestionInteraction.js";
import { Marker, MarkerContent } from "./ui/marker.js";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "./ui/message-scroller.js";

interface TranscriptProps {
  sessionId?: string;
  messages: readonly TranscriptItem[];
  historyMessages: readonly TranscriptItem[];
  streaming: boolean;
  phase?: SessionPhase;
  loading: boolean;
  hidePlaceholder?: boolean;
  renderMode?: ChatRenderMode;
  interactions: readonly AppInteraction[];
  operations: readonly InterruptibleOperation[];
  models: readonly ModelOption[];
  markers: readonly ConversationMarker[];
  modelRef?: string;
  branchActionsDisabled: boolean;
  onRewind(messageId: string): void;
  onCopy(text: string): void;
  onReplay(messageId: string, modelRef: string): void;
  onRespond(response: AppInteractionResponse): Promise<void>;
  hasOlder?: boolean;
  loadingOlder?: boolean;
  olderLoadFailed?: boolean;
  historyPageCount?: number;
  onLoadOlder?: () => void;
  /** Where unread replies began when this chat was opened. */
  unreadDivider?: UnreadDivider;
}

const EMPTY_UI_INTERACTIONS: readonly Extract<AppInteraction, { kind: "ui" }>[] = [];

export const Transcript = memo(function Transcript({
  sessionId,
  messages,
  historyMessages,
  streaming,
  phase,
  loading,
  hidePlaceholder,
  renderMode = "default",
  interactions,
  operations,
  models,
  markers,
  modelRef,
  branchActionsDisabled,
  onRewind,
  onCopy,
  onReplay,
  onRespond,
  hasOlder = false,
  loadingOlder = false,
  olderLoadFailed = false,
  historyPageCount = 0,
  onLoadOlder,
  unreadDivider,
}: TranscriptProps) {
  const [historyControlSlot, setHistoryControlSlot] = useState<HTMLDivElement | null>(null);
  // The transcript remounts per chat, so this marks when the user opened it.
  const [openedAt] = useState(Date.now);
  const rebuild = useMemo(() => outstandingRebuild(messages), [messages]);
  const generationActive = streaming || phase === "compaction" || phase === "retry";
  const previousScrollTopRef = useRef(0);
  const userScrolledUpDuringGenerationRef = useRef(false);
  const inlineUiInteractions = useMemo(() => {
    const filtered = interactions.filter(
      (interaction): interaction is Extract<AppInteraction, { kind: "ui" }> =>
        interaction.kind === "ui" && interaction.presentation.kind === "html",
    );
    return filtered.length === 0 ? EMPTY_UI_INTERACTIONS : filtered;
  }, [interactions]);

  useLayoutEffect(() => {
    previousScrollTopRef.current = 0;
    userScrolledUpDuringGenerationRef.current = false;
  }, [sessionId]);

  useEffect(() => {
    if (!loading && messages.length === 0 && historyMessages.length === 0) {
      markFirstChatRender(sessionId, 0, 0);
    }
  }, [historyMessages.length, loading, messages.length, sessionId]);

  return (
    <ChatImageSession sessionId={sessionId}>
      <TranscriptOpenedAtProvider openedAt={openedAt}>
      <MessageScrollerProvider
        key={sessionId ?? "no-session"}
        autoScroll
        defaultScrollPosition="end"
      >
        <MessageScroller data-pick-session={sessionId} className="transcript" data-render-mode={renderMode}>
        <MessageScrollerViewport
          className="transcript-viewport"
          preserveScrollOnPrepend={false}
          onScroll={(event) => {
            const scrollTop = event.currentTarget.scrollTop;
            if (
              movedUpDuringGeneration(
                previousScrollTopRef.current,
                scrollTop,
                generationActive,
              )
            ) {
              userScrolledUpDuringGenerationRef.current = true;
            }
            previousScrollTopRef.current = scrollTop;
          }}
        >
          <div ref={setHistoryControlSlot} className="transcript-earlier-slot" />
          <MessageScrollerContent className="transcript-content">
            {loading ? (
              <MessageScrollerItem messageId="loading">
                <div className="chat-opening" data-semantic-id="chat-opening" role="status">
                  <div className="chat-opening-head">
                    <AgentMark state="connecting" size={30} />
                    <span className="chat-opening-label">Opening chat</span>
                  </div>
                  <div className="chat-opening-ghosts" aria-hidden="true">
                    <span data-side="user" /><span data-side="assistant" /><span data-side="assistant" data-short="" /><span data-side="user" data-short="" />
                  </div>
                </div>
              </MessageScrollerItem>
            ) : messages.length === 0 &&
              historyMessages.length === 0 &&
              !loadingOlder &&
              !hasOlder ? (
              hidePlaceholder || !CHAT_RENDER_MODES[renderMode].emptyPlaceholder ? null : (
                <MessageScrollerItem messageId="empty">
                  <div className="placeholder empty-hero" data-semantic-id="empty-chat-hero">
                    <span className="empty-hero-mark"><AgentMark state="idle" size={56} /></span>
                    <h1>{timeOfDayGreeting()}</h1>
                    <p>What are we working on?</p>
                    <div className="empty-hero-hints" aria-hidden="true">
                      <span><kbd>/</kbd> commands</span>
                      <span><kbd>⌘K</kbd> search chats</span>
                      <span><kbd>⇧↵</kbd> new line</span>
                    </div>
                  </div>
                </MessageScrollerItem>
              )
            ) : (
              <TranscriptTimeline
                sessionId={sessionId}
                messages={messages}
                historyMessages={historyMessages}
                streaming={streaming}
                renderMode={renderMode}
                markers={markers}
                models={models}
                modelRef={modelRef}
                branchActionsDisabled={branchActionsDisabled}
                olderControlSlot={historyControlSlot}
                hasOlderHistory={hasOlder}
                loadingOlder={loadingOlder}
                olderLoadFailed={olderLoadFailed}
                historyPageCount={historyPageCount}
                onLoadOlder={onLoadOlder}
                onRewind={onRewind}
                onCopy={onCopy}
                onReplay={onReplay}
                uiInteractions={inlineUiInteractions}
                onRespond={onRespond}
                unreadDivider={unreadDivider}
              />
            )}

            {rebuild && !loading && <MessageScrollerItem messageId={rebuild.receiptId} key={rebuild.receiptId}>
              <RebuildProgress jobId={rebuild.jobId} />
            </MessageScrollerItem>}

            {interactions.map((interaction) => {
              if (interaction.kind === "ui" && interaction.presentation.kind === "html") return null;
              if (interaction.kind === "ui" && interaction.presentation.kind === "questions") {
                const input = findUiQuestionsInput(messages, interaction.toolCallId)
                  ?? findUiQuestionsInput(historyMessages, interaction.toolCallId);
                return (
                  <MessageScrollerItem key={interaction.id} messageId={interaction.id}>
                    <UiQuestionInteraction
                      interaction={interaction}
                      title={input ? uiActivityTitle(input) : "Questions"}
                      onRespond={onRespond}
                    />
                  </MessageScrollerItem>
                );
              }
              return (
                <MessageScrollerItem key={interaction.id} messageId={interaction.id}>
                  <Interaction interaction={interaction} models={models} onRespond={onRespond} />
                </MessageScrollerItem>
              );
            })}

            {operations.map((operation) => (
              <MessageScrollerItem key={operation.id} messageId={operation.id}>
                <Operation operation={operation} />
              </MessageScrollerItem>
            ))}

            {phase === "compaction" || phase === "retry" ? (
              <MessageScrollerItem messageId={phase}>
                <Marker role="status" className="thinking">
                  <MarkerContent className="shimmer">
                    {phase === "compaction" ? "Compacting conversation..." : "Retrying..."}
                  </MarkerContent>
                </Marker>
              </MessageScrollerItem>
            ) : null}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton aria-label="Jump to latest message" />
        </MessageScroller>
        <GenerationScrollController
          streaming={generationActive}
          userScrolledUpRef={userScrolledUpDuringGenerationRef}
        />
      </MessageScrollerProvider>
      </TranscriptOpenedAtProvider>
    </ChatImageSession>
  );
});

function GenerationScrollController({
  streaming,
  userScrolledUpRef,
}: {
  streaming: boolean;
  userScrolledUpRef: MutableRefObject<boolean>;
}) {
  const { scrollToEnd } = useMessageScroller();
  const wasStreamingRef = useRef(false);

  useLayoutEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    const action = generationScrollAction(
      wasStreaming,
      streaming,
      userScrolledUpRef.current,
    );
    wasStreamingRef.current = streaming;
    if (action === "start") userScrolledUpRef.current = false;
    if (action) scrollToEnd({ behavior: "auto" });
  }, [scrollToEnd, streaming, userScrolledUpRef]);

  return null;
}

function timeOfDayGreeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 5) return "Burning the midnight oil";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  if (hour < 22) return "Good evening";
  return "Late night session";
}
