import type {
  RuntimeApp, RuntimeToolCall, RuntimeToolResult,
  VoxNexusDownload,
  AppCommand,
  AppCommandCompletion,
  AppInteractionResponse,
  Automation,
  AutomationCreate,
  AutomationRun,
  AutomationUpdate,
  CanvasFileContent,
  CanvasFileEntry,
  CanvasFileList,
  CanvasFileSaved,
  CanvasFileTextEdit,
  CanvasTextFileContent,
  ChatDetails,
  ChatMetadata,
  ChatSearchResult,
  ChatToolPolicyOverrides,
  ChatUpdate,
  ChatUpload,
  CompactionSummary,
  ComposerAction,
  ComposerActionOutcome,
  ComposerActionRun,
  ComposerAutocomplete,
  ComposerCompletion,
  ComposerCompletionRequest,
  ComposerSuggestionRequest,
  ComposerSuggestions,
  DeferredWaitCancelResult,
  DeferredWaitListResponse,
  DesignCommentsInput, DesignCommentsResult,
  FilesystemAccess,
  McpAppRequest,
  McpAppView,
  McpSignInRequest,
  McpSignInResult,
  MessageUiAnswer,
  MessageUiRegistry,
  MessageUiSubmission,
  ModelCatalogRefreshResult,
  ModelProviderState,
  ModelProviderUpdate,
  PiSessionImportCandidate,
  PiSessionImportResult,
  PluginContribution,
  PluginContributionEntry,
  PluginLifecycleRequest,
  PluginPageApproval,
  PluginPageFile,
  PluginPageOpen,
  PluginPageOpened,
  PluginPagePermission,
  PluginPageToolCall,
  PluginPageToolResults,
  PluginPanelFile,
  PluginState,
  PluginStylesheet,
  PluginStylesheetEntry,
  PluginUpdate,
  PrivateCredentialSelectionUpdate,
  PrivateCredentialSlotState,
  ProductConfigState,
  ProductConfigUpdate,
  Project,
  ProjectCreate,
  ProjectThread,
  ProjectThreadCreate,
  QueuedMessageEdit,
  ReviewComment,
  ReviewCommentCreate,
  ReviewCommentExport,
  ReviewCommentExportRequest,
  ReviewCommentStatus,
  ReviewCommentUpdate,
  ReviewComparison,
  ReviewDiff,
  ReviewDiffRequest,
  ReviewFileDiffRequest,
  ReviewMessageCreate,
  ReviewPullRequestRequest,
  ReviewPullRequestResult,
  ReviewSet,
  ReviewSetSendRequest,
  SecuritySettingsState,
  SessionImage,
  SessionMessage,
  SessionTrajectory,
  SkillDocument,
  SkillDocumentUpdate,
  SkillState,
  SkillUpdate,
  SpeechOutput,
  SpeechRequest,
  ToolPolicyDecision,
  ToolPolicyState,
  ToolPolicyTest,
  TrustedDirectoryAccess,
  TrustedDirectoryMutation,
  UnreadableSettingsFile,
  UserInfoFile,
  UserInfoFileUpdate,
} from "@promi/protocol";
import type { ResolvedPluginPageChannel } from "../system/plugins/pages/channel-socket.js";
import type { CredentialVault } from "../vault/store.js";
import type { ComputerHttpService } from "../system/contributions/computer-http.js";
import type { AppStateService } from "../state/app-state.js";
import type { LocalImageDescriptor } from "../filesystem/local-images.js";

export interface WebSocketListenerOptions {
  /** Captured once by serve, then removed from the inherited environment. */
  lifecycleKey?: string;
  lifecycleDrain?: (paused?: boolean, options?: { notice?: true; interrupt?: string }) => Promise<{ paused: boolean; active: number; blockers: { label: string; active: number; oldestMs: number }[] }>;
  token: string;
  subscriptions?: Pick<import("../subscriptions/manager.js").Subscriptions, "cards" | "pauseFromCard">;
  uploads?: { assertChat(id: string): void; save(id: string, name: string, bytes: Buffer): Promise<ChatUpload> };
  appState: Pick<AppStateService, "snapshotSection" | "revisionSnapshot" | "subscribe">;
  interactions: {
    respond(response: AppInteractionResponse): void;
    actions?: { updateSignIn(id: string, server: string, request: McpSignInRequest): Promise<McpSignInResult> };
  };
  service: {
    reloadExtensions(): Promise<number>;
    resetUnreadableSettingsFile(file: UnreadableSettingsFile["file"]): Promise<number>;
    messageUiRegistry?(): MessageUiRegistry;
    submitMessageUiAnswer?(sessionId: string, answer: MessageUiAnswer): Promise<MessageUiSubmission>;
    searchChats(query: string): ChatSearchResult[] | Promise<ChatSearchResult[]>;
    listPiSessionImports(): Promise<PiSessionImportCandidate[]>;
    importPiSessions(ids?: readonly string[]): Promise<PiSessionImportResult>;
    listCommands(id: string): AppCommand[];
    listCommandCompletions(
      id: string,
      command: string,
      prefix: string,
    ): Promise<AppCommandCompletion[]>;
    composerAutocomplete(id: string): ComposerAutocomplete;
    composerSuggestions(id: string, input: ComposerSuggestionRequest, signal?: AbortSignal): Promise<ComposerSuggestions>;
    completeComposer(id: string, input: ComposerCompletionRequest): ComposerCompletion;
    getChatDetails(id: string): ChatDetails;
    listDeferredWaits(id: string): DeferredWaitListResponse | Promise<DeferredWaitListResponse>;
    cancelDeferredWait(sessionId: string, id: string): DeferredWaitCancelResult | Promise<DeferredWaitCancelResult>;
    getSessionTrajectory(id: string): SessionTrajectory | Promise<SessionTrajectory>;
    listSessionHistory(
      id: string,
      before?: string,
      limit?: number,
    ): { items: unknown[]; nextBefore: string | null } | Promise<{ items: unknown[]; nextBefore: string | null }>;
    readTranscriptImage(id: string, messageId: string, index: number): Promise<{ bytes: Uint8Array; contentType: LocalImageDescriptor["contentType"] }>;
    getCompactionSummary(id: string, markerId: string): CompactionSummary | Promise<CompactionSummary>;
    resolveSessionImage(id: string, path: string): LocalImageDescriptor;
    resolveSessionFileImage(id: string, path: string): LocalImageDescriptor;
    listSessionFiles(id: string, path?: string, offset?: number): CanvasFileList;
    openRuntimeApp?(id: string, app: RuntimeApp, theme: "dark" | "light"): { html: string; libraries: string[]; title: string; token?: string };
    invokeRuntimeApp?(id: string, token: string, call: RuntimeToolCall, signal: AbortSignal): Promise<RuntimeToolResult>;
    closeRuntimeApp?(id: string, token: string): void;
    readSessionFile(id: string, path: string): CanvasFileContent;
    resolveSessionFile(id: string, path: string): CanvasFileEntry;
    getReviewComparison(id: string, input: ReviewDiffRequest): Promise<ReviewComparison>;
    getReviewPullRequest(id: string, input: ReviewPullRequestRequest): Promise<ReviewPullRequestResult>;
    getReviewFileDiff(id: string, input: ReviewFileDiffRequest): Promise<ReviewDiff>;
    designComments(id: string, input: DesignCommentsInput): DesignCommentsResult;
    listReviewComments(id: string, repoPath: string, branch: string): ReviewComment[];
    createReviewComment(id: string, input: ReviewCommentCreate): ReviewComment;
    createReviewReply(
      id: string,
      commentId: string,
      input: ReviewMessageCreate,
    ): ReviewComment | undefined;
    sendReviewComments(id: string, input: ReviewSetSendRequest): Promise<ReviewSet>;
    exportReviewComments(
      id: string,
      input: ReviewCommentExportRequest,
    ): Promise<ReviewCommentExport>;
    updateReviewComment(
      id: string,
      commentId: string,
      input: ReviewCommentUpdate,
    ): ReviewComment | undefined;
    updateReviewCommentStatuses(
      id: string,
      ids: readonly string[],
      status: ReviewCommentStatus,
    ): ReviewComment[];
    deleteReviewComment(id: string, commentId: string): boolean;
    renameSessionFile(id: string, path: string, name: string): CanvasFileEntry;
    deleteSessionFile(id: string, path: string): void;
    writeSessionFile(id: string, path: string, content: string, revision: string): CanvasTextFileContent;
    patchSessionFile(
      id: string,
      path: string,
      edits: readonly CanvasFileTextEdit[],
      revision: string,
      length: number,
    ): CanvasFileSaved;
    submitSessionMessage(id: string, message: SessionMessage): Promise<void>;
    sendQueuedMessages(sessionId: string, ids: readonly string[]): Promise<void>;
    editQueuedMessage(sessionId: string, id: string, input: QueuedMessageEdit): void | Promise<void>;
    removeQueuedMessage(sessionId: string, id: string): void | Promise<void>;
    reorderPendingWork(sessionId: string, ids: readonly string[]): void | Promise<void>;
    interruptSession(id: string, text: string, images?: SessionImage[], timezone?: string): Promise<void>;
    rewindSession(id: string, messageId: string, retainImages?: boolean): Promise<string | import("@promi/protocol").ConversationRewindResult>;
    replaySession(
      id: string,
      messageId: string,
      model: { provider: string; id: string },
    ): Promise<void>;
    addTrustedDirectory(path: string, access: TrustedDirectoryAccess): FilesystemAccess;
    removeTrustedDirectory(path: string): FilesystemAccess;
    modifyChatTrustedDirectories(id: string, mutation: TrustedDirectoryMutation): ChatMetadata;
    updateConfig(update: ProductConfigUpdate): ProductConfigState;
    securitySettings(): SecuritySettingsState;
    updateSecurityPolicies(update: ToolPolicyState): ToolPolicyState;
    testSecurity(input: ToolPolicyTest, signal?: AbortSignal): Promise<ToolPolicyDecision>;
    securityClassifiers(): string[];
    chatSecurity(chatId: string): ChatToolPolicyOverrides;
    updateChatSecurity(chatId: string, input: unknown): ChatToolPolicyOverrides;
    getUserInfo(): UserInfoFile;
    updateUserInfo(update: UserInfoFileUpdate): UserInfoFile;
    markSessionViewed(sessionId: string): void | Promise<void>;
    markSessionUnread(sessionId: string): void;
    clearChatDisplayModes(): { cleared: number };
    markSessionTemporary(sessionId: string): void;
    updatePlugin(id: string, update: PluginUpdate): Promise<PluginState>;
    runPluginLifecycle(request: PluginLifecycleRequest): Promise<unknown>;
    listPluginContributions(): { contributions: PluginContribution[] };
    listComposerActions?(): { actions: ComposerAction[] } | Promise<{ actions: ComposerAction[] }>;
    runComposerAction?(sessionId: string, plugin: string, id: string, request: ComposerActionRun, signal: AbortSignal): Promise<ComposerActionOutcome>;
    composerSendApprovals?(): { approvals: Array<{ plugin: string; approvedAt: string }> };
    voxNexusProgress?(): number | null;
    importVoxNexus?(data: Buffer | VoxNexusDownload, signal: AbortSignal): Promise<void>;
    allowComposerSend?(plugin: string): void;
    computerService?(): ComputerHttpService;
    listSpeechOutputs?(): { outputs: SpeechOutput[] };
    speak?(sessionId: string, plugin: string, id: string, request: SpeechRequest, signal: AbortSignal): Promise<{ wav?: Buffer }>;
    setVoiceMode?(sessionId: string, on: boolean): void;
    revokeComposerSend?(plugin: string): void;
    pluginPagePermission?(plugin: string, id: string): PluginPagePermission;
    resolvePluginPageChannel?(sessionId: string, token: string, name: string): ResolvedPluginPageChannel;
    watchPluginPageChannelAuthority?(sessionId: string, token: string, name: string, identity: string, revoke: () => void): () => void;
    pluginPageApprovals?(): { approvals: PluginPageApproval[] };
    revokePluginPageApproval?(fingerprint: string): void;
    openPluginPage?(sessionId: string, plugin: string, id: string, input: PluginPageOpen): PluginPageOpened;
    consumePluginPage?(sessionId: string, token: string): { html: string; policy: string } | undefined;
    readPluginPageFile?(sessionId: string, token: string): PluginPageFile;
    writePluginPageFile?(sessionId: string, token: string, content: string, revision: string): CanvasTextFileContent;
    closePluginPage?(sessionId: string, token: string): void;
    callPluginPageTools?(sessionId: string, token: string, calls: readonly PluginPageToolCall[], signal?: AbortSignal): Promise<PluginPageToolResults>;
    readPluginContributionEntry(plugin: string, id: string): PluginContributionEntry;
    listPluginStylesheets(): { stylesheets: PluginStylesheet[] };
    readPluginStylesheet(plugin: string): PluginStylesheetEntry;
    resolvePluginPanelFile(sessionId: string, plugin: string, id: string): PluginPanelFile;
    openMcpAppView?(sessionId: string, appId: string): McpAppView | undefined;
    requestMcpApp?(sessionId: string, appId: string, request: McpAppRequest, signal: AbortSignal): Promise<unknown>;
    closeMcpAppView?(sessionId: string, appId: string, token: string): boolean;
    consumeMcpAppDocument?(sessionId: string, token: string): string | undefined;
    closeMcpApp(sessionId: string, appId: string): { closed: boolean };
    markCanvasPresentationOpened(sessionId: string, presentationId: string): { opened: boolean };
    readSkillDocument?(id: string): SkillDocument;
    saveSkillDocument?(id: string, input: SkillDocumentUpdate): SkillDocument;
    updateSkill(id: string, update: SkillUpdate): SkillState | Promise<SkillState>;
    vault?: CredentialVault;
    submitVaultInput?(id: string, input: { value: string; expectedRevision: number }): Promise<unknown>;
    refreshModelCatalog(provider?: string): Promise<ModelCatalogRefreshResult>;
    updateModelProvider(id: string, update: ModelProviderUpdate, scope?: { signal?: AbortSignal }): Promise<ModelProviderState>;
    privateCredentialSlots?(): Promise<PrivateCredentialSlotState[]>;
    updatePrivateCredentialSlot?(slot: string, update: PrivateCredentialSelectionUpdate, scope?: { signal?: AbortSignal }): Promise<PrivateCredentialSlotState>;
    selectModelProvider(id: string, modelId: string): Promise<ModelProviderState>;
    signOutMcp?(server: string, revision: string): Promise<McpSignInResult>;
    updateMcpSignIn?(server: string, input: McpSignInRequest): Promise<McpSignInResult>;
    reconnectMcpServer?(server: string, revision: string): Promise<void>;
    updateMcpServerEnabled?(server: string, enabled: boolean, revision?: string, background?: boolean): Promise<{ enabled: boolean }>;
    respondToModelProviderOAuth(id: string, code: string): ModelProviderState;
    cancelModelProviderOAuth(id: string): ModelProviderState;
    updateChat(id: string, update: ChatUpdate): unknown;
    removeChatResource(id: string, uri: string): unknown;
    deleteSession(id: string): Promise<void>;
    createProject?(input: ProjectCreate): Promise<Project>;
    createProjectThread?(projectId: string, input: ProjectThreadCreate): Promise<ProjectThread>;
    readProjectFile?(projectId: string, file: "instructions.md" | "plan.md"): UserInfoFile;
    updateProjectInstructions?(projectId: string, content: string, revision: string): UserInfoFile;
    moveProjectUp?(projectId: string): Project;
    renameProject?(projectId: string, name: string): Project;
    setProjectArchived?(projectId: string, archived: boolean): Project | Promise<Project>;
    setProjectSnoozedTill?(projectId: string, snoozedTill: number | null): Project;
    createAutomation?(input: AutomationCreate): Automation;
    updateAutomation?(id: string, input: AutomationUpdate, revision: number): Automation;
    deleteAutomation?(id: string, revision: number): void;
    runAutomation?(id: string, revision: number, inputArguments?: Record<string, unknown>): AutomationRun;
  };
  /** Opt-in read-only diagnostics; omitted by ordinary and remote launchers. */
  debugTranscript?: (id: string) => Promise<string>;
  host?: string;
  port?: number;
  /** Override only for deterministic transport tests. */
  stateSyncIntervalMs?: number;
}
