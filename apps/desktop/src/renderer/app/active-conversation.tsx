import { Promi } from "../components/Promi.js";
import { listCommands, type ChatSession } from "@promi/client";
import type {
  AppInteraction,
  AppInteractionResponse,
  ChatMetadata,
  CoreActivityState,
  CoreConnection,
  Project,
  SessionImage,
  SessionPhase,
  SessionTrajectory,
  ThinkingLevel,
} from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";

import type { resolveChatView } from "../chat-render-mode.js";
import {
  markChatOpenComposerReady,
  type ChatOpenProfile,
} from "../chat-open-profiler.js";
import { AskPromiUnreadPill } from "../components/AskPromiUnreadPill.js";
import { CatchUpAction } from "../components/CatchUpAction.js";
import { ChatVisibilityAction } from "../components/ChatVisibilityAction.js";
import { ChatResourcesControl } from "../components/ChatResources.js";
import { Composer, costSummaryLabel, type ComposerDisabledReason } from "../components/Composer.js";
import { ComposerChatChip } from "../components/ComposerChatChip.js";
import { SubscriptionChip } from "../components/SubscriptionChip.js";
import { ComposerChip } from "../components/ComposerChip.js";
import { ComposerModelSelector } from "../components/ComposerModelSelector.js";
import { ComposerOverlay } from "../components/ComposerOverlay.js";
import { ConversationViewReceipt } from "../components/ConversationViewReceipt.js";
import { ExtensionUiPanels } from "../components/ExtensionUi.js";
import { MobileConversationComposer } from "../components/MobileComposerWorkspace.js";
import type { useModelSetup } from "../use-model-setup.js";
import ModelOnboarding from "../components/ModelOnboarding.js";
import { PendingWork } from "../components/PendingWork.js";
import { RecoveredDraftBanner } from "../components/RecoveredDraftOffer.js";
import { Transcript } from "../components/Transcript.js";
import { thinkingLevelLabel } from "../components/ui/model-selector.js";
import { ComposerCanvasButton, ComposerNavButton } from "../components/WorkspaceNavigation.js";
import { WrapUpAction } from "../components/WrapUpAction.js";
import { hasPendingMessage } from "../composer-submit.js";
import { conversationTurnCosts } from "../conversation-costs.js";
import { markMessageComposerReady, markMessagePendingCommit } from "../message-send-profiler.js";
import type { enabledModelOptions } from "../model-options.js";
import { mightHaveSessionHistory, useSessionHistory } from "../session-history-query.js";
import {
  isActiveSessionSubmitPending,
  isSessionAttachmentPending,
  type SessionComposerDraft,
  type SessionTransition,
} from "../session-loading.js";
import { useUnreadDividerOnOpen } from "../unread-divider.js";
import {
  EMPTY_CONVERSATION_MARKERS,
  EMPTY_NOTICES,
  EMPTY_OPERATIONS,
  type AppPage,
} from "./helpers.js";
import type { RemoteStateStore } from "./remote-state-store.js";

export interface ActiveConversationProps {
  remoteStateStore: RemoteStateStore;
  connection: CoreConnection | undefined;
  activity: CoreActivityState | undefined;
  mobile: boolean;
  appPage: AppPage;
  routeIsLoading: boolean;
  protocolReconnecting: boolean;
  sessionTransition: SessionTransition | undefined;
  activeSessionId: string | undefined;
  displaySessionId: string | undefined;
  profileSessionId: string | undefined;
  activeMetadata: ChatMetadata | undefined;
  activeCoordinatorProject: Project | undefined;
  trajectory: SessionTrajectory | undefined;
  trajectoryPending: boolean;
  remoteRef: RefObject<ChatSession | undefined>;
  chatOpenProfileRef: RefObject<ChatOpenProfile | undefined>;
  manuallyUnreadSessionIdsRef: RefObject<Set<string>>;
  submitPendingSessionIds: ReadonlySet<string>;
  activeMessageActionBusy: boolean;
  modelOptions: ReturnType<typeof enabledModelOptions>;
  modelMissing: boolean;
  modelSetup: ReturnType<typeof useModelSetup>;
  modelSetupNeeded: boolean;
  askPromiRoute: boolean;
  askPanelVisible: boolean;
  renderMode: ReturnType<typeof resolveChatView>["renderMode"];
  interactions: readonly AppInteraction[];
  failedChatId: string | undefined;
  composerRecovery: ReactNode;
  activeComposerDraft: SessionComposerDraft | undefined;
  recoveredMainDraftText: string | undefined;
  onRestoreRecoveredMainDraft(): void;
  onDiscardRecoveredMainDraft(): void;
  onDraftApplied(id: number, sessionId: string | undefined): void;
  onOpenModelSetup(): void;
  onOpenAskPanel(): void;
  onShowSessionNotice(sessionId: string, message: string): void;
  onSelectModel(ref: string, thinking: ThinkingLevel): Promise<void>;
  onSelectThinkingLevel(level: ThinkingLevel): Promise<void>;
  onSelectModelPair(pair: { model: string; thinking: ThinkingLevel }): Promise<void>;
  onSend(text: string, images: readonly SessionImage[]): Promise<boolean>;
  onSteer(text: string, images: readonly SessionImage[], intent: "default" | "explicit"): Promise<boolean>;
  onStop(): void;
  onCatchUp(): Promise<void>;
  onWrapUp(): Promise<void>;
  onRewind(messageId: string): void;
  onCopy(text: string): void;
  onReplay(messageId: string, ref: string): void;
  onRespond(response: AppInteractionResponse): Promise<void>;
  getChatSession(): ChatSession | undefined;
}

/**
 * Isolated conversation boundary subscribing to live Chord `ChatSessionState` updates so token
 * deltas during streaming never cascade into root `App()`, `ChatList`, or shell chrome.
 */
export function ActiveConversation({
  remoteStateStore,
  connection,
  activity,
  mobile,
  appPage,
  routeIsLoading,
  protocolReconnecting,
  sessionTransition,
  activeSessionId,
  displaySessionId,
  profileSessionId,
  activeMetadata,
  activeCoordinatorProject,
  trajectory,
  trajectoryPending,
  remoteRef,
  chatOpenProfileRef,
  manuallyUnreadSessionIdsRef,
  submitPendingSessionIds,
  activeMessageActionBusy,
  modelOptions,
  modelMissing,
  modelSetup,
  modelSetupNeeded,
  askPromiRoute,
  askPanelVisible,
  renderMode,
  interactions,
  failedChatId,
  composerRecovery,
  activeComposerDraft,
  recoveredMainDraftText,
  onRestoreRecoveredMainDraft,
  onDiscardRecoveredMainDraft,
  onDraftApplied,
  onOpenModelSetup,
  onOpenAskPanel,
  onShowSessionNotice,
  onSelectModel,
  onSelectThinkingLevel,
  onSelectModelPair,
  onSend,
  onSteer,
  onStop,
  onCatchUp,
  onWrapUp,
  onRewind,
  onCopy,
  onReplay,
  onRespond,
  getChatSession,
}: ActiveConversationProps) {
  const remoteState = useSyncExternalStore(
    remoteStateStore.subscribe,
    remoteStateStore.getSnapshot,
    remoteStateStore.getSnapshot,
  );
  const sessionLoading = routeIsLoading || Boolean(displaySessionId && displaySessionId !== activeSessionId) ||
    (remoteState?.snapshot.id === activeSessionId && remoteState?.attached === false) || isSessionAttachmentPending({
      transition: sessionTransition,
      activeSessionId,
      remoteSessionId: remoteRef.current?.id,
      snapshotSessionId: remoteState?.snapshot?.id,
    });
  // Captured before the view receipt clears it; Ask Promi only.
  const unreadDivider = useUnreadDividerOnOpen(
    displaySessionId,
    activeMetadata,
    displaySessionId !== undefined && displaySessionId === profileSessionId,
  );
  const activeOperations = useMemo(() => {
    const filtered = activity?.operations.filter((operation) => operation.sessionId === activeSessionId) ?? [];
    return filtered.length === 0 ? EMPTY_OPERATIONS : filtered;
  }, [activeSessionId, activity?.operations]);
  const activeContextUsage = activeSessionId
    ? activity?.contextUsage[activeSessionId]
    : undefined;
  const activeConversationMarkers =
    (activeSessionId ? activity?.conversationMarkers[activeSessionId] : undefined) ??
    EMPTY_CONVERSATION_MARKERS;
  const [noticeNow, setNoticeNow] = useState(() => Date.now());
  const sessionNoticeCandidates = useMemo(() => {
    if (!activeSessionId) return EMPTY_NOTICES;
    const filtered = activity?.notices.filter((item) => item.sessionId === activeSessionId) ?? [];
    return filtered.length === 0 ? EMPTY_NOTICES : filtered;
  }, [activeSessionId, activity?.notices]);
  useEffect(() => {
    const now = Date.now();
    let nextExpiry = Number.POSITIVE_INFINITY;
    for (const item of sessionNoticeCandidates) {
      if (item.expiresAt > now && item.expiresAt < nextExpiry) nextExpiry = item.expiresAt;
    }
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setNoticeNow(Date.now()), Math.max(50, nextExpiry - now + 25));
    return () => window.clearTimeout(timer);
  }, [sessionNoticeCandidates, noticeNow]);
  const activeNotices = useMemo(() => {
    if (sessionNoticeCandidates.length === 0) return EMPTY_NOTICES;
    const cutoff = Math.max(noticeNow, Date.now());
    const filtered = sessionNoticeCandidates.filter((item) => item.expiresAt > cutoff);
    return filtered.length === 0 ? EMPTY_NOTICES : filtered;
  }, [noticeNow, sessionNoticeCandidates]);
  const authoritativeTranscript =
    remoteState && remoteState.snapshot?.id === displaySessionId
      ? remoteState.transcript
      : undefined;
  const liveTranscript = authoritativeTranscript ?? trajectory?.items ?? [];
  const visibleConversationReady = Boolean(authoritativeTranscript || trajectory);
  const history = useSessionHistory(
    activeSessionId,
    activeConversationMarkers,
    Boolean(activeSessionId) && Boolean(authoritativeTranscript) && !sessionLoading,
    authoritativeTranscript?.[0]?.id,
    Boolean(authoritativeTranscript) &&
      mightHaveSessionHistory(liveTranscript, activeMetadata?.messageCount ?? 0),
    liveTranscript,
  );
  const phase: SessionPhase | undefined = remoteState?.snapshot?.phase;
  const protocolBusy = phase !== undefined && phase !== "idle";
  const activeSubmitPending = isActiveSessionSubmitPending(
    submitPendingSessionIds,
    activeSessionId,
    protocolBusy,
  );
  const busy = protocolBusy || activeSubmitPending;
  const generating = phase === "turn" || activeSubmitPending;
  useLayoutEffect(() => {
    if (!activeSessionId) return;
    if (activeSubmitPending) markMessagePendingCommit(activeSessionId);
    else markMessageComposerReady(activeSessionId);
  }, [activeSessionId, activeSubmitPending]);

  const costHistory = useMemo(
    () => conversationTurnCosts(remoteState?.transcript ?? []),
    [remoteState?.transcript],
  );
  // A plugin activation reloads the chat's extensions; refetch so new commands appear without a page refresh.
  const extensionGeneration = remoteState?.snapshot.id === activeSessionId
    ? remoteState?.snapshot.extensionGeneration
    : undefined;
  const { data: commands = [] } = useQuery({
    queryKey: ["session-commands", connection?.httpOrigin, activeSessionId, extensionGeneration],
    placeholderData: (previous, previousQuery) => previousQuery?.queryKey[2] === activeSessionId ? previous : undefined,
    queryFn: async () => {
      if (!connection || !activeSessionId) return [];
      return listCommands(connection, activeSessionId);
    },
    enabled: Boolean(connection && activeSessionId),
    staleTime: 30_000,
  });

  const model = remoteState?.snapshot?.model;
  const modelRef = model ? `${model.provider}/${model.id}` : undefined;
  const thinkingLevel = remoteState?.snapshot?.thinkingLevel ?? "off";
  const pickerModelRef = modelOptions.some((option) => `${option.provider}/${option.id}` === modelRef)
    ? modelRef : undefined;
  const chatModelReady = modelOptions.some((option) => option.authenticated &&
    `${option.provider}/${option.id}` === modelRef);
  const composerDisabledReason: ComposerDisabledReason | undefined =
    !activeSessionId || sessionLoading
      ? "opening"
      : protocolReconnecting
        ? "reconnecting"
        : interactions.length > 0 && !busy
          ? "interaction"
          : activeSubmitPending
            ? "submitting"
            : !chatModelReady && !busy
              ? "model"
              : undefined;
  useLayoutEffect(() => {
    const profile = chatOpenProfileRef.current;
    if (profile && profile.sessionId === activeSessionId && composerDisabledReason === undefined) {
      markChatOpenComposerReady(profile);
    }
  }, [activeSessionId, chatOpenProfileRef, composerDisabledReason]);

  const matchingSnapshot =
    activeSessionId && remoteState?.snapshot.id === activeSessionId
      ? remoteState.snapshot
      : undefined;
  const pendingWork = matchingSnapshot?.pendingWork;
  const runFailure = matchingSnapshot?.runFailure;
  const compactionFailure = matchingSnapshot?.compactionFailure;

  // Keep model and cost reachable from the composer on desktop and phones, with live status chips at the top.
  const selectedModel = modelOptions.find((option) => `${option.provider}/${option.id}` === pickerModelRef);
  const modelLabel = `${selectedModel?.name ?? pickerModelRef ?? "Choose a model"}${selectedModel && thinkingLevel !== "off" ? ` · ${thinkingLevelLabel(thinkingLevel)}` : ""}`;
  const showComposerModelChip = Boolean(activeSessionId);
  const visibilityAction = !sessionLoading && activeMetadata?.kind === "chat" &&
    activeMetadata.id === activeSessionId && !activeCoordinatorProject
    ? <ChatVisibilityAction chatId={activeMetadata.id} surface={modelMissing ? "chip" : "options"} /> : null;
  const chatOptions = showComposerModelChip && !modelMissing ? (
    <ComposerChatChip
      touch={mobile}
      modelLabel={modelLabel}
      modelPicker={
        <ComposerModelSelector
          key={activeSessionId}
          inline
          models={modelOptions}
          modelRef={pickerModelRef}
          thinkingLevel={thinkingLevel}
          disabled={busy || sessionLoading || protocolReconnecting}
          onModelChange={(ref, thinking) => void onSelectModel(ref, thinking)}
          onThinkingChange={(level) => void onSelectThinkingLevel(level)}
          onPairChange={onSelectModelPair}
        />
      }
      costLabel={costSummaryLabel(EMPTY_NOTICES, costHistory)}
      costHistory={costHistory}
      contextUsage={activeContextUsage}
      notices={activeNotices}
      runFailure={runFailure}
      compactionFailure={compactionFailure}
    >
      {visibilityAction}
    </ComposerChatChip>
  ) : null;

  const activeTurnStartedAt = generating
    ? liveTranscript.findLast((item) => item.role === "user")?.timestamp
    : undefined;
  const catchUpActive = chatModelReady && activeMetadata?.kind === "chat" &&
    activeMetadata.messageCount > 0 &&
    remoteState?.snapshot?.id === activeMetadata.id &&
    phase === "idle" &&
    !sessionLoading &&
    !protocolReconnecting &&
    interactions.length === 0;
  const composerTopAction = useMemo<ReactNode>(
    () => (
      <>
        <CatchUpAction
          active={catchUpActive}
          lastMessageAt={activeMetadata?.lastMessageAt}
          onCatchUp={onCatchUp}
        />
        <WrapUpAction
          active={generating}
          startedAt={activeTurnStartedAt}
          onWrapUp={onWrapUp}
        />
      </>
    ),
    [
      activeMetadata?.lastMessageAt,
      activeTurnStartedAt,
      catchUpActive,
      generating,
      onCatchUp,
      onWrapUp,
    ],
  );

  const newChat = activeMetadata?.kind === "chat" && !busy && !failedChatId && !sessionLoading &&
    !trajectoryPending && !modelSetupNeeded && !composerRecovery && !interactions.length &&
    !liveTranscript.length && !history.items.length && !history.hasOlder && !history.loadingOlder;

  return (
    <main className="chat" data-testid="conversation" data-semantic-id="conversation" data-onboarding={modelSetupNeeded ? "true" : undefined} data-kind={activeMetadata?.kind ?? "loading"} data-status={interactions.length > 0 ? "waiting" : busy ? "running" : "idle"}>
      <ConversationViewReceipt chatId={activeMetadata?.id} onError={onShowSessionNotice}
        enabled={Boolean(activeMetadata?.needsAttention && !modelSetupNeeded && appPage !== "automations" && !routeIsLoading && visibleConversationReady && !manuallyUnreadSessionIdsRef.current.has(activeMetadata.id))} />

      {modelSetupNeeded && !composerRecovery ? (
        <section className="model-onboarding-page" data-semantic-id="model-setup">
          <ModelOnboarding setup={modelSetup} />
        </section>
      ) : (
        <>
          <Transcript
            key={`transcript:${displaySessionId ?? "no-session"}`}
            sessionId={displaySessionId}
            hidePlaceholder={newChat}
            messages={liveTranscript}
            historyMessages={history.items}
            markers={activeConversationMarkers}
            streaming={generating}
            phase={phase}
            loading={
              liveTranscript.length === 0 &&
              !failedChatId && (sessionLoading || (Boolean(displaySessionId) && trajectoryPending))
            }
            renderMode={renderMode}
            interactions={interactions}
            operations={activeOperations}
            models={modelOptions}
            modelRef={modelRef}
            branchActionsDisabled={
              !activeSessionId ||
              busy ||
              sessionLoading ||
              protocolReconnecting ||
              activeMessageActionBusy
            }
            onRewind={onRewind}
            onCopy={onCopy}
            onReplay={onReplay}
            onRespond={onRespond}
            hasOlder={history.hasOlder}
            loadingOlder={history.loadingOlder}
            olderLoadFailed={history.olderLoadFailed}
            historyPageCount={history.pageCount}
            onLoadOlder={history.loadOlder}
            unreadDivider={unreadDivider}
          />
          <MobileConversationComposer><ComposerOverlay>
            {newChat ? <NewChatPrompt key={`prompt:${activeSessionId}`} /> : null}
            <div className="composer-context-float" key={`context:${activeSessionId ?? "no-session"}`}>
              <div className="composer-top-action" data-testid="composer-context-strip" data-semantic-id="composer-context-strip" role="region" aria-label="Conversation connections and actions" tabIndex={0}>
                {/* Reading and tab order match priority: action needed, timely actions, status, then reference and settings. */}
                {showComposerModelChip && modelMissing ? <ComposerChip tone="accent" onClick={onOpenModelSetup}>Connect a model</ComposerChip> : null}
                {!askPromiRoute && !askPanelVisible ? <AskPromiUnreadPill sessionId={profileSessionId} onOpen={onOpenAskPanel} /> : null}
                {composerTopAction}
                <ExtensionUiPanels sessionId={activeSessionId} placement="aboveEditor" />
                {activeSessionId && activeSessionId === displaySessionId && <SubscriptionChip sessionId={activeSessionId}
                  readOnly={!authoritativeTranscript || sessionLoading || protocolReconnecting} />}
                <ChatResourcesControl sessionId={activeSessionId} />
                {modelMissing ? visibilityAction : null}
                {!mobile ? chatOptions : null}
              </div>
              {mobile && chatOptions ? <div className="mobile-composer-options">{chatOptions}</div> : null}
            </div>
            <div key={activeSessionId} className="queued-messages pending-conversation-work composer-pending-card" data-semantic-id="pending-conversation-work" data-testid="pending-conversation-work">
              {recoveredMainDraftText ? <RecoveredDraftBanner text={recoveredMainDraftText}
                disabled={composerDisabledReason === "opening"} onAdd={onRestoreRecoveredMainDraft} onDiscard={onDiscardRecoveredMainDraft} /> : null}
              {activeSessionId && pendingWork ? (
                <PendingWork sessionId={activeSessionId} items={pendingWork} interrupting={busy} />
              ) : null}
            </div>
            {composerRecovery}
            <div className={composerRecovery ? "hidden" : "contents"}>
            <Composer
              key={`composer:${activeSessionId ?? "no-session"}`}
              sessionId={activeSessionId}
              chatTitle={activeMetadata?.id === activeSessionId
                ? activeCoordinatorProject?.name ?? activeMetadata?.title
                : activeSessionId && activeSessionId === profileSessionId ? "Promi" : undefined}
              disabledReason={composerDisabledReason}
              streaming={busy}
              hasQueuedMessage={hasPendingMessage(pendingWork)}
              interruptible={activeOperations.length > 0}
              phase={phase}
              commands={commands}
              extensionGeneration={extensionGeneration}
              contextUsage={activeContextUsage}
              notices={activeNotices}
              costHistory={costHistory}
              draft={activeComposerDraft}
              onDraftApplied={onDraftApplied}
              onSend={onSend}
              onSteer={onSteer}
              onStop={onStop}
              getChatSession={getChatSession}
              mobileLeading={<ComposerNavButton />}
              mobileTrailing={<ComposerCanvasButton />}
            />
            </div>
            <ExtensionUiPanels sessionId={activeSessionId} placement="belowEditor" />
          </ComposerOverlay></MobileConversationComposer>
        </>
      )}
    </main>
  );
}

function NewChatPrompt() {
  // Choose once when the chat opens so the heading stays still while typing.
  const [prompt] = useState(() => {
    const now = new Date();
    const hour = now.getHours();
    const day = now.getDay();
    const pick = (choices: string[]) => choices[Math.floor(Math.random() * choices.length)];
    if (hour < 5 || hour >= 22) return pick(["What’s on your mind?", "A late-night idea?", "What’s keeping you up?"]);
    if (day === 1 && hour < 12) return pick(["What’s first this week?", "How shall we start the week?"]);
    if (day === 5 && hour >= 15 && hour < 18) return pick(["What’s left for this week?", "Anything to wrap up?"]);
    if (day === 0 || day === 6) return pick(["Any weekend ideas?", "What are you curious about?", "What’s on your mind?"]);
    if (hour < 12) return pick(["Good morning.", "What’s first today?", "How shall we start the day?"]);
    if (hour < 18) return pick(["What’s next?", "What are we working on?", "What’s on your mind?"]);
    return pick(["Good evening.", "What’s on your mind tonight?", "Any ideas for tomorrow?"]);
  });
  return <h1 className="new-chat-prompt">
    <Promi mode="idle" size={88} />
    {prompt}
  </h1>;
}
