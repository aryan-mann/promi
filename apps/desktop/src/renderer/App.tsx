import { AppRoute } from "../../scripts/app-routes.mjs";
import { WORKSPACE_ROUTE_ID, workspaceRouteId } from "./app-route-ids.js";
import { pageEntry, settingsOverAutomations, showAutomation } from "./workspace-page.js";
import { getRouteApi, Outlet, useMatch, useRouter, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { errorMessage } from "./api.js";
import { ConversationPageContent, SettingsRouteContent } from "./route-pages.js";
import { flash } from "./flash.js";
import { DynamicIsland } from "./components/DynamicIsland.js";
import { useModelSetup } from "./use-model-setup.js";
import { useCoreAppState } from "./app-state-query.js";
import { CanvasWorkspace } from "./canvas/CanvasWorkspace.js";
import { canvasPresentationDelivery } from "./canvas/presentation-delivery.js";
import { CompletionNotifications } from "./components/CompletionNotifications.js";
import { ExtensionUiNotifications } from "./components/ExtensionUi.js";
import { settingsDestination, type SettingsView } from "./settings-layout.js";
import { SettingsNavigationProvider } from "./components/SettingsNavigation.js";
import { ReadAloudProvider } from "./voice/read-aloud.js";
import { ChatList } from "./components/ChatList.js";
import { PluginSidebarEntries } from "./components/PluginSidebarEntries.js";
import { PluginStylesheets } from "./components/PluginStylesheets.js";
import { AskPromiButton } from "./components/AskPromiButton.js";
import { ChatSurface } from "./app-shell/chat-surface.js";
import { isSurfaceChatId } from "./chat-organization.js";
import { chatDisplayDefault } from "./chat-display-default.js";
import { resolveChatView } from "./chat-render-mode.js";
import { ChatSearch } from "./components/ChatSearch.js";
import { AppSettings } from "./components/AppSettings.js";
import { UnreadableSettingsScreen } from "./components/UnreadableSettingsScreen.js";
import type { SidebarHandle } from "./components/Sidebar.js";
import { ConnectionsDialog } from "./components/ConnectionSettings.js";
import { NavIsland, NewChatButton } from "./components/UtilityBar.js";
import { AskPromiLauncher } from "./components/MobileComposerWorkspace.js";
import { readLegacyMainDraft } from "./legacy-main-draft.js";
import { AskPromiPanel, AskPromiProvider, WorkspacePromiRail } from "./components/AskPromiPanel.js";
import { hasUsableSelectedModel, shouldShowModelOnboarding } from "./model-onboarding-state.js";
import { SidebarLayout } from "./components/SidebarLayout.js";
import { WorkExpansionProvider } from "./components/WorkExpansion.js";
import { useMobileLayout } from "./use-mobile-layout.js";
import { enabledModelOptions } from "./model-options.js";
import { isActiveSessionSubmitPending, isUtilityChatNavigationDisabled } from "./session-loading.js";
import { matchingTrajectory, useSessionTrajectory } from "./session-trajectory-query.js";
import { reusableEmptyChat } from "./new-chat-reuse.js";
import { markRendererMounted } from "./chat-open-profiler.js";
import { ActiveConversation } from "./app-shell/active-conversation.js";
import { BootCover, composerRecoveryFor, WorkspaceRecovery } from "./app-shell/connection-gates.js";
import { EMPTY_INTERACTIONS, EMPTY_PROJECTS, type AppPage, type HistoryMode } from "./app-shell/helpers.js";
import { useAppNotices, useNoticeToasts } from "./app-shell/use-app-notices.js";
import { useAskPanel } from "./app-shell/use-ask-panel.js";
import { useChatOrganization } from "./app-shell/use-chat-organization.js";
import { useChatRuntime } from "./app-shell/use-chat-runtime.js";
import { useMessageSubmission } from "./app-shell/use-message-submission.js";
import { useRouteSynchronization } from "./app-shell/use-route-synchronization.js";
import { useThemePreference } from "./app-shell/use-theme-preference.js";
import { useTranscriptActions } from "./app-shell/use-transcript-actions.js";

// Temporarily disable the top activity island without removing its implementation.
const SHOW_ACTIVITY_ISLAND = false;

const workspaceRoute = getRouteApi(WORKSPACE_ROUTE_ID);

/**
 * A view over the standalone core.
 *
 * The product client owns attachments and Chord owns live state replication. TanStack Router
 * owns page selection; React attaches the selected chat and renders its snapshots.
 */
export function App() {
  const mobile = useMobileLayout();
  const router = useRouter();
  const { chat: requestedChatId } = workspaceRoute.useSearch();
  const routeHref = useRouterState({ select: (state) => state.location.href });
  const routeIsLoading = useRouterState({ select: (state) => state.isLoading });
  const automationsMatch = useMatch({ from: workspaceRouteId(AppRoute.Automations), shouldThrow: false });
  const projectMatch = useMatch({ from: workspaceRouteId(AppRoute.Project), shouldThrow: false });
  const onboardingMatch = useMatch({ from: workspaceRouteId(AppRoute.Onboarding), shouldThrow: false });
  const settingsOpen = Boolean(useMatch({ from: workspaceRouteId(AppRoute.Settings), shouldThrow: false }));
  const appPage: AppPage = settingsOpen ? "settings" : automationsMatch ? "automations" : projectMatch ? "project" : onboardingMatch ? "onboard" : "chat";
  const {
    connection,
    activity,
    workspaceDirectory,
    modelProviders,
    bootstrap,
    chatState,
    bootstrapChatsReady,
    error: stateError,
    workspaceStatus,
    refreshRequired,
  } = useCoreAppState();
  const projects = bootstrap?.projects ?? EMPTY_PROJECTS;
  const projectThreads = bootstrap?.projectThreads ?? [];
  const requestedProject = projects.find((project) => project.id === projectMatch?.params.projectId);
  const canvasPresentations = activity?.canvasPresentations;
  // Items presented before this window loaded open later only if no canvas has shown them yet,
  // even when the first loaded page has no canvas, such as Automations.
  useEffect(() => {
    if (canvasPresentations) canvasPresentationDelivery.observe(canvasPresentations);
  }, [canvasPresentations]);
  const routeChatId = projectMatch ? requestedProject?.coordinatorChatId : requestedChatId;
  const [projectViewRevision, setProjectViewRevision] = useState(0);
  const navigateToChat = useCallback((chat: string, historyMode: HistoryMode = "push") =>
    router.navigate({
      to: AppRoute.Chat,
      search: (current) => ({ ...current, chat }),
      replace: historyMode === "replace",
    }), [router]);
  const modelSetup = useModelSetup();
  const startingChat = modelSetup.selection.isPending;
  const modelProviderReady = hasUsableSelectedModel(modelProviders ?? []);
  // Only once the catalogue has loaded can "no usable model" be told apart from "still loading".
  const modelMissing = modelProviders !== undefined && !modelProviderReady;
  const [browsingWithoutModel, setBrowsingWithoutModel] = useState(false);
  // After setup succeeds, a later model loss should keep the conversation visible.
  useEffect(() => {
    if (modelProviderReady && !startingChat) setBrowsingWithoutModel(true);
  }, [modelProviderReady, startingChat]);
  const sidebarRef = useRef<SidebarHandle | null>(null);
  const notices = useAppNotices();
  const { setNotice, showSessionNotice } = notices;

  useEffect(() => {
    markRendererMounted();
  }, []);

  const [theme, setTheme] = useThemePreference();
  const runtime = useChatRuntime({
    connection, refreshRequired, workspaceDirectory, appPage, routeIsLoading, navigateToChat, setNotice,
  });
  const {
    remoteRef,
    activeSessionIdRef,
    remoteStateStore,
    navigationIntents,
    supersedeSessionTransition,
    sessionTransition,
    protocolConnected,
    protocolReconnecting,
    activeSessionId: selectedId,
    openFailureId,
    protocolBusy,
    hasAuthoritativeSnapshot,
    refreshProtocol,
    attachSession,
    createChat,
  } = runtime;
  const surfaceId = appPage === "chat" && isSurfaceChatId(routeChatId) ? routeChatId : undefined;
  const activeSessionId = surfaceId || isSurfaceChatId(selectedId) ? undefined : selectedId;
  const navigateToSettings = useCallback((view?: SettingsView) => {
    void router.navigate({ to: AppRoute.Settings, search: settingsDestination(view),
      state: settingsOpen ? true : automationsMatch ? settingsOverAutomations
        : pageEntry(requestedChatId ?? activeSessionId, projectMatch?.params.projectId),
    });
  }, [router, settingsOpen, automationsMatch, requestedChatId, activeSessionId, projectMatch?.params.projectId]);
  const profileSessionId = bootstrap?.mainChat.sessionId;
  const displaySessionId = appPage === "onboard"
    ? profileSessionId
    : routeChatId ?? (projectMatch ? undefined : activeSessionId);
  const trajectoryQuery = useSessionTrajectory(connection, isSurfaceChatId(displaySessionId) ? undefined : displaySessionId);
  const submission = useMessageSubmission({
    connection, activeSessionId, activeSessionIdRef, remoteRef, showSessionNotice, setNotice,
  });

  const allChats = chatState?.chats;
  const mainChat = useMemo(() => allChats?.find((chat) => chat.id === profileSessionId), [allChats, profileSessionId]);
  const askPromiState = useMemo(() => ({ metadata: mainChat, activity }), [mainChat, activity]);
  const {
    chatRecords,
    listedSessions,
    markChatUnread,
    updateChatMetadata,
    renameChat,
    setChatPinned,
    archiveListedChat,
    restoreChat,
    deleteListedChat,
  } = useChatOrganization({ connection, allChats, runtime, navigateToChat, showSessionNotice, setNotice });

  const openProfile = useCallback(async () => {
    if (!profileSessionId) return;
    await navigateToChat(profileSessionId);
  }, [navigateToChat, profileSessionId]);

  useRouteSynchronization({
    runtime, appPage, bootstrapChatsReady, routeChatId, routeHref, routeIsLoading,
    profileSessionId, requestedProject, listedSessions, navigateToChat,
  });

  const activeMetadata = allChats?.find((session) => session.id === displaySessionId);
  const activeCoordinatorProject = activeMetadata
    ? projects.find((project) => project.coordinatorChatId === activeMetadata.id)
    : undefined;
  const trajectory = matchingTrajectory(trajectoryQuery.data, displaySessionId);
  const activeSubmitPending = isActiveSessionSubmitPending(
    submission.submitPendingSessionIds,
    activeSessionId,
    protocolBusy,
  );
  const busy = protocolBusy || activeSubmitPending;
  const modelOptions = useMemo(
    () => enabledModelOptions(modelProviders ?? []),
    [modelProviders],
  );
  const deviceDisplayMode = chatDisplayDefault.use();
  const askPromiRoute = appPage === "chat" && profileSessionId !== undefined && routeChatId === profileSessionId;
  const chatView = resolveChatView({
    deviceDisplayMode,
    displayMode: activeMetadata?.displayMode,
  });
  const interactions = useMemo(() => {
    const filtered = (activity?.interactions ?? []).filter(
      (interaction) => interaction.sessionId === activeSessionId,
    );
    return filtered.length === 0 ? EMPTY_INTERACTIONS : filtered;
  }, [activeSessionId, activity?.interactions]);
  // Never replace the conversation with setup before we know whether it has pending requests.
  const modelSetupNeeded = activity !== undefined && shouldShowModelOnboarding({
    conversation: appPage === "chat" && !surfaceId,
    ready: !modelMissing,
    startingChat,
    browsing: browsingWithoutModel,
    working: busy,
    waiting: interactions.length > 0,
  });
  const openModelSetup = useCallback(() => setBrowsingWithoutModel(false), []);
  const selectChat = useCallback((sessionId: string) => {
    sidebarRef.current?.closeOnNavigation();
    // Already looking at it: say so instead of silently doing nothing.
    if (appPage === "chat" && routeChatId === sessionId) { flash("conversation"); return; }
    setBrowsingWithoutModel(true);
    void navigateToChat(sessionId);
  }, [appPage, navigateToChat, routeChatId]);
  const showConversation = useCallback(() => {
    if (appPage !== "automations") return;
    const target = selectedId ?? profileSessionId;
    if (target) void navigateToChat(target);
  }, [appPage, selectedId, profileSessionId, navigateToChat]);
  const createNewChat = useCallback(() => {
    sidebarRef.current?.closeOnNavigation();
    // Without project membership we cannot tell whether an empty chat is safe to reuse.
    const reusable = bootstrap && reusableEmptyChat(chatRecords, {
      activeChatId: activeSessionId, projects: bootstrap.projects, projectThreads: bootstrap.projectThreads,
    });
    if (reusable) { if (reusable !== activeSessionId) void navigateToChat(reusable); return; }
    void createChat("push");
  }, [activeSessionId, bootstrap, chatRecords, createChat, navigateToChat]);
  const openProfileChat = useCallback(() => {
    sidebarRef.current?.closeOnNavigation();
    void openProfile();
  }, [openProfile]);
  const { askPanelOpen, openAskPanel, closeAskPanel, expandAskPanel } = useAskPanel({
    mobile, sidebarRef, askPromiRoute, openProfileChat,
  });
  const openProject = useCallback((projectId: string) => {
    setProjectViewRevision((revision) => revision + 1);
    sidebarRef.current?.closeOnNavigation();
    navigationIntents.begin();
    supersedeSessionTransition();
    void router.navigate({ to: AppRoute.Project, params: { projectId }, search: { chat: undefined } });
  }, [navigationIntents, router, supersedeSessionTransition]);
  const openAutomations = useCallback(() => {
    sidebarRef.current?.closeOnNavigation();
    navigationIntents.begin();
    supersedeSessionTransition();
    void router.navigate({
      to: AppRoute.Automations,
      search: {},
      state: settingsOpen ? showAutomation({ kind: "overview" }) : automationsMatch ? true
        : pageEntry(requestedChatId ?? activeSessionId, projectMatch?.params.projectId),
    });
  }, [navigationIntents, router, supersedeSessionTransition, settingsOpen, automationsMatch, requestedChatId, activeSessionId, projectMatch?.params.projectId]);
  const transcriptActions = useTranscriptActions({
    connection,
    activeSessionId,
    recoveredDraftChatId: askPromiRoute && activeSessionId === profileSessionId ? profileSessionId : undefined,
    showSessionNotice,
    setNotice,
  });
  const { recoveredMainDraft } = transcriptActions;

  // Drop the boot cover as soon as meaningful content is ready: either a direct `?chat=` trajectory
  // preview, a linked chat shell, or `bootstrap && chats`, without waiting for slow secondary
  // catalogues like models, settings, or Pi runtime attachment.
  const bootDone = Boolean(
    stateError || refreshRequired || trajectory || (surfaceId && connection) || bootstrapChatsReady || hasAuthoritativeSnapshot,
  );

  const fatalError = stateError ? errorMessage(stateError) : undefined;
  useNoticeToasts(notices, surfaceId ?? activeSessionId);

  const failedChatId = openFailureId === (routeChatId ?? activeSessionId) ? openFailureId : undefined;
  const composerRecovery = composerRecoveryFor({
    refreshRequired,
    reconnecting: protocolReconnecting,
    failedChatId,
    modelMissing,
    modelSetupNeeded,
    onRetryConnection: refreshProtocol,
    onRetryChat: (chatId) => void attachSession(chatId),
    onOpenModelSetup: openModelSetup,
  });

  const utilityChatNavigationDisabled = isUtilityChatNavigationDisabled({
    protocolConnected,
    protocolReconnecting,
    creatingChat: sessionTransition?.kind === "create",
  });
  // Ask Promi beside the page. Hidden while the page itself is Ask Promi, so one chat never has two composers.
  const askPanelVisible = askPanelOpen && !askPromiRoute && profileSessionId !== undefined;
  const newChatDisabled = utilityChatNavigationDisabled || !workspaceDirectory || refreshRequired;
  const chatSearchControl = (
          utilityChatNavigationDisabled ? undefined : <ChatSearch
            onOpenChat={(result) => {
              if (result.archived) restoreChat(result.chatId);
              selectChat(result.chatId);
            }}
          />
  );
  // One chat list: the desktop nav island peeks it, phones keep their Chats surface.
  const chatList = (
        <ChatList
          loading={!chatState}
          newChatAction={<NewChatButton className="sidebar-new-chat" disabled={newChatDisabled} onCreate={createNewChat} />}
          header={(
            <>
              <AskPromiButton
                sessionId={profileSessionId}
                active={profileSessionId !== undefined && activeSessionId === profileSessionId}
                disabled={!profileSessionId || utilityChatNavigationDisabled}
                onOpen={openProfileChat}
                onMarkUnread={markChatUnread}
              />
              <PluginSidebarEntries
                mainChatId={profileSessionId}
                disabled={!profileSessionId || utilityChatNavigationDisabled}
                onOpenMainChat={openProfileChat}
              />
            </>
          )}
          chats={chatRecords}
          projects={projects}
          projectThreads={projectThreads}
          activeProjectId={projectMatch?.params.projectId}
          onOpenProject={openProject}
          activeChatId={surfaceId ?? activeSessionId}
          onSelect={selectChat}
          onRename={renameChat}
          onMarkUnread={markChatUnread}
          onSetPinned={setChatPinned}
          onArchive={archiveListedChat}
          onDelete={deleteListedChat}
        />
  );
  const shell = (
    <SettingsNavigationProvider settingsOpen={settingsOpen} openSettings={navigateToSettings}>
    <ReadAloudProvider>
    <WorkExpansionProvider sessionId={activeSessionId}>
    <AskPromiProvider open={askPanelOpen} pageIsMainChat={askPromiRoute} connection={connection} appState={askPromiState}
      mainChatId={profileSessionId} models={modelOptions} modelReady={modelProviderReady}
      onOpen={openAskPanel} onClose={closeAskPanel} onExpand={expandAskPanel} onRespond={submission.respondToUi}>
    <SidebarLayout
      sidebarRef={sidebarRef}
      canvasAvailable={Boolean(activeSessionId)}
      composerView={settingsOpen || appPage === "automations" || modelSetupNeeded ? "main" : "conversation"}
      centerDockedChat={appPage === "chat" && !modelSetupNeeded}
      mobileMainComposer={modelSetupNeeded || askPanelVisible || askPromiRoute ? null : <AskPromiLauncher disabled={!profileSessionId} onOpen={openAskPanel} unsent={readLegacyMainDraft(profileSessionId) !== undefined} />}
      onOpenConversation={showConversation}
      assistant={<AskPromiPanel besidePage={settingsOpen || appPage === "automations"} />}
      appBar={SHOW_ACTIVITY_ISLAND && !modelSetupNeeded ? <DynamicIsland mainChatId={profileSessionId} activeChatId={activeSessionId} promiOpen={askPanelVisible || askPromiRoute}
        onOpenChat={selectChat} onOpenAskPromi={openAskPanel}
        onOpenChatList={() => sidebarRef.current?.expand()} /> : undefined}
      utilityBar={modelSetupNeeded ? null :
        <NavIsland
          newChat={<NewChatButton disabled={newChatDisabled} onCreate={createNewChat} />}
          chats={chatList}
          search={chatSearchControl}
          automationsActive={appPage === "automations"}
          onOpenAutomations={openAutomations}
        />
      }
      sidebar={mobile ? chatList : undefined}
    >
      <div className="flex h-full min-h-0 flex-col" data-semantic-id="connection-aware-workspace">
      <ConnectionsDialog workspaceStatus={workspaceStatus} chatStatus={protocolConnected ? "connected" : protocolReconnecting ? "reconnecting" : "connecting"} />
      {!bootstrapChatsReady && (fatalError || refreshRequired) ? (
        <WorkspaceRecovery refreshRequired={refreshRequired} />
      ) : (
      <div className="min-h-0 flex-1">
      <ConversationPageContent value={surfaceId ? (
        <ChatSurface key={surfaceId} id={surfaceId} status={refreshRequired ? "refresh" : workspaceStatus}
          update={updateChatMetadata} onArchive={archiveListedChat} onRestore={restoreChat} />
      ) : <CanvasWorkspace
        sessionId={activeSessionId}
        projectId={requestedProject?.id
          ?? projectThreads.find((thread) => thread.chatId === activeSessionId)?.projectId
          ?? projects.find((project) => project.coordinatorChatId === activeSessionId)?.id}
        projectRoute={Boolean(requestedProject)}
        projectViewRevision={projectViewRevision}
        presentations={canvasPresentations}
        promiAvailable={!askPromiRoute && profileSessionId !== undefined}
        placement="side"
      >
        <ActiveConversation
          remoteStateStore={remoteStateStore}
          connection={connection}
          activity={activity}
          mobile={mobile}
          appPage={appPage}
          routeIsLoading={routeIsLoading}
          protocolReconnecting={protocolReconnecting}
          sessionTransition={sessionTransition}
          activeSessionId={activeSessionId}
          displaySessionId={displaySessionId}
          profileSessionId={profileSessionId}
          activeMetadata={activeMetadata}
          activeCoordinatorProject={activeCoordinatorProject}
          trajectory={trajectory}
          trajectoryPending={trajectoryQuery.isPending}
          remoteRef={remoteRef}
          chatOpenProfileRef={runtime.chatOpenProfileRef}
          manuallyUnreadSessionIdsRef={runtime.manuallyUnreadSessionIdsRef}
          submitPendingSessionIds={submission.submitPendingSessionIds}
          activeMessageActionBusy={transcriptActions.activeMessageActionBusy}
          modelOptions={modelOptions}
          modelMissing={modelMissing}
          modelSetup={modelSetup}
          modelSetupNeeded={modelSetupNeeded}
          askPromiRoute={askPromiRoute}
          askPanelVisible={askPanelVisible}
          renderMode={chatView.renderMode}
          interactions={interactions}
          failedChatId={failedChatId}
          composerRecovery={composerRecovery}
          activeComposerDraft={transcriptActions.activeComposerDraft}
          recoveredMainDraftText={recoveredMainDraft.text}
          onRestoreRecoveredMainDraft={transcriptActions.restoreRecoveredMainDraft}
          onDiscardRecoveredMainDraft={recoveredMainDraft.discard}
          onDraftApplied={transcriptActions.pageComposerDraftApplied}
          onOpenModelSetup={openModelSetup}
          onOpenAskPanel={openAskPanel}
          onShowSessionNotice={showSessionNotice}
          onSelectModel={submission.selectModel}
          onSelectThinkingLevel={submission.selectThinkingLevel}
          onSelectModelPair={submission.selectModelPair}
          onSend={submission.send}
          onSteer={submission.steer}
          onStop={submission.stopFromComposer}
          onCatchUp={submission.catchUp}
          onWrapUp={submission.wrapUp}
          onRewind={transcriptActions.rewindFromTranscript}
          onCopy={transcriptActions.copyFromTranscript}
          onReplay={transcriptActions.replayFromTranscript}
          onRespond={submission.respondToUi}
          getChatSession={submission.getChatSession}
        />
      </CanvasWorkspace>
      }>
        <SettingsRouteContent value={<AppSettings onReloaded={refreshProtocol}
          theme={theme} onThemeChange={setTheme} onRestore={restoreChat} onDelete={deleteListedChat} />}>
          {settingsOpen || appPage === "automations" ? <WorkspacePromiRail><Outlet /></WorkspacePromiRail> : <Outlet />}
        </SettingsRouteContent>
      </ConversationPageContent>
      </div>
      )}
      </div>
    </SidebarLayout>
    </AskPromiProvider>
    </WorkExpansionProvider>
    </ReadAloudProvider>
    </SettingsNavigationProvider>
  );

  return (
    <>
      <CompletionNotifications />
      <ExtensionUiNotifications sessionId={activeSessionId} diagnostics={bootstrap?.diagnostics} />
      <PluginStylesheets />
      <BootCover done={bootDone} />
      {bootDone ? shell : null}
      <UnreadableSettingsScreen />
    </>
  );
}
