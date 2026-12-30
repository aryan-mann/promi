import { VOXNEXUS_FILES, VOXNEXUS_PATH, VOXNEXUS_DOWNLOAD_PATH, voxNexusDownloadSchema, voxNexusProgressSchema, type VoxNexusDownload, chatUploadSchema, type ChatUpload } from "@promi/protocol";
import {
  messageUiAnswerSchema, messageUiRegistrySchema, messageUiSubmissionSchema,
  pageHttp, pluginPagePermissionSchema, securityHttp, designAssetsHttp, runtimeAppHttp, runtimeLibraryPath, type RuntimeApp, type RuntimeToolCall,
  type PluginPageOpen, type PluginPageToolCall,
} from "@promi/protocol";
export { ChatClient, ChatSession, type ChatSessionState, type ClientOptions, type ConnectionStateChange } from "./chat.js";
import { performanceSnapshotSchema, type PerformanceSnapshot } from "@promi/protocol";
import { checkPasswordResponse, onPasswordRequired } from "./authentication.js";
import { browserMessageTimezone } from "./message-timezone.js";
export { PasswordRequiredError, onPasswordRequired, checkPasswordResponse } from "./authentication.js";

/** Bounded local diagnostics; never returns prompts, file paths or authentication values. */
export async function fetchPerformanceSnapshot(connection: CoreConnection): Promise<PerformanceSnapshot> {
  const response = await coreFetch(authenticatedUrl(`${connection.httpOrigin}/app/performance`, connection.token));
  if (!response.ok) throw new Error(`Could not read performance diagnostics (${response.status})`);
  return performanceSnapshotSchema.parse(await response.json());
}
export type { AttachmentDescriptor } from "@promi/protocol";
export { fetchLifecycleStatus, prepareLifecycle, confirmLifecycle, cancelLifecycle, interruptLifecycle } from "./lifecycle.js";
export * from "./vault.js";
export * from "./private-credentials.js";
export * from "./computers.js";
import { webSocketLink, type Link } from "@earendil-works/chord";
import { io } from "socket.io-client";
import {
  type HttpEndpoint,
  designCommentsHttp, type DesignCommentsInput, type DesignCommentsResult,
  automationHttp, commandHttp, fileHttp, pluginHttp, projectHttp, reviewHttp, sessionHttp, settingsHttp,
  canvasPresentationOpenedResultSchema,
  coreConnectionSchema,
  appReloadResultSchema,
  canvasFileReadRequestSchema,
  type DeferredWaitListResponse,
  type DeferredWaitCancelResult,
  chatSearchResponseSchema,
  coreStateEnvelopeSchema,
  coreStateInvalidationSchema,
  coreStateRevisionsSchema,
  PROMI_APP_CONTRACT_VERSION,
  appContractSchema,
  refreshRequiredSchema,
  htmlPreviewCapabilitySchema, mcpAppViewSchema, type McpAppRequest,
  htmlPreviewCreateSchema,
  mcpSignInRequestSchema, mcpSignInCardRequestSchema, mcpSignInResultSchema, type McpSignInRequest, type McpSignInResult,
  mcpServerEnabledRequestSchema, mcpEnabledResultSchema, mcpReconnectRequestSchema, mcpReconnectResultSchema,
  modelProviderOAuthResponseSchema,
  piSessionImportResultSchema,
  piSessionImportCandidatesSchema,
  piSessionImportRequestSchema,
  type PiSessionImportCandidate,
  type UnreadableSettingsFile,
  pluginStateSchema,
  pluginLifecycleRequestSchema,
  pluginLifecycleInspectSchema,
  composerActionOutcomeSchema,
  type ComposerAction,
  type ComposerActionOutcome,
  type ComposerActionRun,
  type SpeechOutput,
  modelCatalogRefreshRequestSchema,
  modelCatalogRefreshResultSchema,
  modelProviderStateSchema,
  type SkillDocument,
  type SkillDocumentUpdate,
  type ChatToolPolicyOverrides,
  type SecuritySettingsState,
  type ToolPolicyState,
  type ToolPolicyTest,
  type ToolPolicyDecision,
  type AppCommand,
  type AppCommandCompletion,
  type ComposerAutocomplete,
  type ComposerCompletion,
  type ComposerCompletionRequest,
  type ComposerSuggestionRequest,
  type ComposerSuggestions,
  type Automation,
  type AutomationCreate,
  type AutomationRun,
  type AutomationUpdate,
  type Project,
  type ProjectCreate,
  type ProjectThread,
  type ProjectThreadCreate,
  type CanvasFileContent,
  type CanvasFileEntry,
  type CanvasFileList,
  type FolderBrowseResult,
  type CanvasTextFileContent,
  type CanvasFileWriteRequest,
  type CanvasFilePatchRequest,
  type CanvasFileSaved,
  type AppInteractionResponse,
  type ChatDetails,
  type ChatUpdate,
  type ChatMetadata,
  type ChatSearchResult,
  type CompactionSummary,
  type CanvasPresentationOpenedResult,
  type CoreConnection,
  type CoreStateEnvelope,
  type CoreStateInvalidation,
  type CoreStateRevisions,
  type CoreStateSection,
  type FilesystemAccess,
  type ProductConfigState,
  type ProductConfigUpdate,
  type PiSessionImportResult,
  type ReviewComment,
  type ReviewCommentBatchStatus,
  type ReviewCommentCreate,
  type ReviewCommentExport,
  type ReviewCommentExportRequest,
  type ReviewCommentUpdate,
  type ReviewMessageCreate,
  type ReviewComparison,
  type ReviewDiff,
  type ReviewDiffRequest,
  type ReviewFileDiffRequest,
  type ReviewPullRequestRequest,
  type ReviewPullRequestResult,
  type ReviewSet,
  type ReviewSetSendRequest,
  type SkillState,
  type SkillUpdate,
  type PluginState,
  type PluginUpdate,
  type PluginLifecycleRequest,
  type ManagedPlugin,
  type PluginContribution,
  type PluginContributionEntry,
  type PluginStylesheet,
  type PluginStylesheetEntry,
  type PluginPanelFile,
  type ModelCatalogRefreshRequest,
  type ModelCatalogRefreshResult,
  type ModelProviderState,
  type ModelProviderUpdate,
  sessionHistorySchema,
  sessionTrajectorySchema,
  type QueuedMessageEdit,
  type SessionHistory,
  type SessionTrajectory,
  type SessionImage,
  type TrustedDirectoryAccess,
  type TrustedDirectoryMutation,
  type UserInfoFile,
  type UserInfoFileUpdate,
} from "@promi/protocol";

const CORE_HTTP_TIMEOUT_MS = 15_000;
/** Matches the core's wait for running chats before a plugin change applies (plus slack). */
const PLUGIN_CHANGE_TIMEOUT_MS = 11 * 60_000;
const CORE_WEBSOCKET_TIMEOUT_MS = 10_000;
const CORE_TURN_TIMEOUT_MS = 30 * 60_000;

export interface CoreResponseProfile {
  bytes: number | undefined;
  serverTiming: string | undefined;
  traceId?: string;
  bodyReadMs?: number;
  validationMs?: number;
}

export { pageGeneration, generationsMatch } from "./generation.js";
import { pageGeneration, generationsMatch, generationHeaders, generationUrl } from "./generation.js";

export class CoreHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "CoreHttpError";
  }
}

/**
 * The core speaks another app contract version than this client was built for, usually because
 * Promi was upgraded while this page stayed open. Reloading loads the matching client.
 */
export class RefreshRequiredError extends Error {
  constructor(readonly coreContract: number) {
    super("Promi was updated. Reload to continue.");
    this.name = "RefreshRequiredError";
  }
}

let requiresRefresh = false;
export function isRefreshRequired(): boolean { return requiresRefresh; }

/** Check discovery before constructing or attaching a new protocol client. */
export function assertPageGeneration(connection: CoreConnection): void {
  if (!generationsMatch(pageGeneration(), connection.generation)) throw refreshRequired(PROMI_APP_CONTRACT_VERSION);
}

const refreshRequiredListeners = new Set<(coreContract: number) => void>();

/** Be told once per detection that the core needs a reloaded client. Returns an unsubscribe. */
export function onRefreshRequired(listener: (coreContract: number) => void): () => void {
  refreshRequiredListeners.add(listener);
  return () => refreshRequiredListeners.delete(listener);
}

export function refreshRequired(coreContract: number): RefreshRequiredError {
  requiresRefresh = true;
  for (const listener of refreshRequiredListeners) listener(coreContract);
  return new RefreshRequiredError(coreContract);
}

/** Timing hooks for development-only protocol diagnostics. */
export interface WebSocketReceiveProfile {
  /** Uncompressed Chord JSON text (diagnostics only). */
  data: string;
  receivedAt: number;
  receivedAtEpochMs: number;
  eventTimestamp: number;
  eventAtEpochMs: number;
  handlerDelayMs: number;
  bytes: number;
}

export interface WebSocketHandledProfile extends WebSocketReceiveProfile {
  handledAt: number;
  handlingMs: number;
}

/** Open one authenticated Chord link. The renderer owns reconnect/backoff. */
export function createWebSocketTransportFactory(
  connection: CoreConnection,
  WebSocketImplementation: typeof WebSocket = WebSocket,
  onReceive?: (profile: WebSocketReceiveProfile) => void,
  onHandled?: (profile: WebSocketHandledProfile) => void,
): () => Promise<Link> {
  const url = generationUrl(authenticatedUrl(connection.webSocketUrl, connection.token), pageGeneration());
  return async () => {
    const socket = new WebSocketImplementation(url);
    socket.binaryType = "arraybuffer";
    // Optional timing listeners bracket Chord's synchronous JSON delivery. They do not
    // parse, filter, or change frames; validation and packed rejection belong to Chord.
    let received: WebSocketReceiveProfile | undefined;
    if (onReceive || onHandled) socket.addEventListener("message", (event) => {
      received = undefined;
      if (typeof event.data !== "string") return;
      const receivedAt = performance.now();
      received = {
        data: event.data, receivedAt, receivedAtEpochMs: Date.now(),
        eventTimestamp: event.timeStamp, eventAtEpochMs: performance.timeOrigin + event.timeStamp,
        handlerDelayMs: receivedAt - event.timeStamp, bytes: new TextEncoder().encode(event.data).byteLength,
      };
      onReceive?.(received);
    });
    // Install before awaiting open: an early server hello must be queued, not lost.
    const link = webSocketLink(socket, { compress: false, acceptPacked: false });
    const unsubscribeAuth = onPasswordRequired(() => link.close("Sign in to Promi again."));
    link.onClose(unsubscribeAuth);
    socket.addEventListener("error", () => link.close("Connection failed"), { once: true });
    if (onHandled) socket.addEventListener("message", () => {
      if (!received) return;
      const handledAt = performance.now();
      onHandled({ ...received, handledAt, handlingMs: handledAt - received.receivedAt });
      received = undefined;
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const cleanup = (): void => {
          globalThis.clearTimeout(timer);
          socket.removeEventListener("open", onOpen);
          socket.removeEventListener("error", onError);
          socket.removeEventListener("close", onError);
        };
        const onOpen = (): void => { cleanup(); resolve(); };
        const onError = (): void => { cleanup(); reject(new Error("Could not connect to Promi core")); };
        const timer = globalThis.setTimeout(() => {
          cleanup();
          reject(new Error("Promi core connection timed out"));
        }, CORE_WEBSOCKET_TIMEOUT_MS);
        socket.addEventListener("open", onOpen, { once: true });
        socket.addEventListener("error", onError, { once: true });
        socket.addEventListener("close", onError, { once: true });
      });
      if (link.closed) throw new Error("Promi core is disconnected");
      return link;
    } catch (error) {
      link.close("Connection failed");
      throw error;
    }
  };
}

export async function fetchCoreStateSection(
  connection: CoreConnection,
  section: CoreStateSection,
  onResponse?: (profile: CoreResponseProfile) => void,
): Promise<CoreStateEnvelope> {
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/state/${encodeURIComponent(section)}`,
      connection.token,
    ),
  );
  if (!response.ok) throw new Error(`Promi core returned ${response.status}`);
  const bodyAt = performance.now();
  const body: unknown = await response.json();
  const validationAt = performance.now();
  const envelope = coreStateEnvelopeSchema.parse(body);
  onResponse?.({ ...responseProfile(response), bodyReadMs: validationAt - bodyAt,
    validationMs: performance.now() - validationAt });
  if (envelope.section !== section) {
    throw new Error(`Promi core returned ${envelope.section} state for ${section}`);
  }
  return envelope;
}

export interface CoreStateSubscriptionCallbacks {
  onInvalidate(event: CoreStateInvalidation): void;
  onSync(revisions: CoreStateRevisions): void;
  /** The core's app contract version, on every connection. A different version also notifies {@link onRefreshRequired}. */
  onContract?(version: number): void;
  onConnect?(): void;
  onDisconnect?(error: Error): void;
  onError?(error: Error): void;
}

/**
 * Subscribe to small, revisioned product-state updates over Socket.IO.
 *
 * HTTP section resources remain authoritative. Connect and periodic sync events
 * carry the current revision map, allowing TanStack Query to refetch anything it missed.
 */
export function subscribeCoreState(
  connection: CoreConnection,
  callbacks: CoreStateSubscriptionCallbacks,
): () => void {
  let closed = false;
  const socket = io(connection.httpOrigin, {
    path: "/app/socket.io",
    transports: ["websocket"],
    auth: { token: connection.token },
    query: pageGeneration() ? { promiGeneration: pageGeneration() } : {},
    autoConnect: false,
    reconnection: true,
    timeout: CORE_WEBSOCKET_TIMEOUT_MS,
  });

  socket.on("app:invalidate", (value: unknown) => {
    try {
      callbacks.onInvalidate(coreStateInvalidationSchema.parse(value));
    } catch (error) {
      callbacks.onError?.(asError(error));
    }
  });
  socket.on("app:contract", (value: unknown) => {
    const contract = appContractSchema.safeParse(value);
    if (!contract.success) {
      callbacks.onError?.(asError(contract.error));
      return;
    }
    callbacks.onContract?.(contract.data.version);
    if (contract.data.version !== PROMI_APP_CONTRACT_VERSION) refreshRequired(contract.data.version);
  });
  socket.on("app:sync", (value: unknown) => {
    try {
      callbacks.onSync(coreStateRevisionsSchema.parse(value));
    } catch (error) {
      callbacks.onError?.(asError(error));
    }
  });
  socket.on("connect", () => callbacks.onConnect?.());
  socket.on("disconnect", (reason) => {
    if (!closed) callbacks.onDisconnect?.(new Error(`Promi state connection closed: ${reason}`));
  });
  socket.on("connect_error", (error) => {
    if (!closed) callbacks.onDisconnect?.(error);
  });
  socket.connect();

  return () => {
    closed = true;
    socket.disconnect();
  };
}

export async function fetchSessionImage(
  connection: CoreConnection,
  sessionId: string,
  path: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/images`,
      connection.token,
    ),
    {
      method: "POST",
      body: JSON.stringify({ path }),
      ...(signal ? { signal } : {}),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;
    throw new Error(typeof body?.error === "string" ? body.error : `Could not load image (${response.status})`);
  }
  return response.blob();
}

export async function fetchTranscriptImage(
  connection: CoreConnection,
  sessionId: string,
  messageId: string,
  index: number,
  signal: AbortSignal,
): Promise<Blob> {
  const response = await coreFetch(authenticatedUrl(
    `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/history/${encodeURIComponent(messageId)}/images/${index}`,
    connection.token,
  ), { signal });
  if (!response.ok) throw new Error("Could not load image");
  return response.blob();
}

export async function listSessionFiles(
  connection: CoreConnection,
  sessionId: string,
  path?: string,
  signal?: AbortSignal,
  offset = 0,
): Promise<CanvasFileList> {
  return requestJson(connection, fileHttp.list, [sessionId], { path: path || undefined, offset: offset || undefined }, "Could not list files", { signal });
}

/** Folder names inside `path` (home when omitted), for the folder picker. */
export async function browseFolders(
  connection: CoreConnection,
  path?: string,
  signal?: AbortSignal,
): Promise<FolderBrowseResult> {
  return requestJson(connection, fileHttp.browse, [], path ? { path } : {}, "Could not open that folder", { signal });
}

export async function resolveSessionFile(
  connection: CoreConnection,
  sessionId: string,
  path: string,
  signal?: AbortSignal,
): Promise<CanvasFileEntry> {
  return requestJson(connection, fileHttp.resolve, [sessionId], { path }, "Could not open path", { signal });
}

export async function fetchSessionFileDownload(
  connection: CoreConnection,
  sessionId: string,
  path: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const input = canvasFileReadRequestSchema.parse({ path });
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/files/download`,
      connection.token,
    ),
    {
      method: "POST",
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;
    throw new Error(
      typeof body?.error === "string" ? body.error : `Could not download file (${response.status})`,
    );
  }
  return response.blob();
}

export async function fetchSessionFileImage(
  connection: CoreConnection,
  sessionId: string,
  path: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const input = canvasFileReadRequestSchema.parse({ path });
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/files/image`,
      connection.token,
    ),
    {
      method: "POST",
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;
    throw new Error(
      typeof body?.error === "string" ? body.error : `Could not load image (${response.status})`,
    );
  }
  return response.blob();
}

export async function readSessionFile(
  connection: CoreConnection,
  sessionId: string,
  path: string,
  signal?: AbortSignal,
): Promise<CanvasFileContent> {
  return requestJson(connection, fileHttp.read, [sessionId], { path }, "Could not read file", { signal });
}

// A page shares in-flight reads and the browser retains immutable build bytes
// across visits. No app data, user files or credentials belong in the cache key.
const libraryRequests = new Map<string, Promise<string>>();
export function fetchRuntimeLibrary(connection: CoreConnection, digest: string): Promise<string> {
  const url = new URL(runtimeLibraryPath(digest), connection.httpOrigin);
  const existing = libraryRequests.get(url.href);
  if (existing) return existing;
  const integrity = `sha256-${btoa(digest.replace(/../gu, hex => String.fromCharCode(parseInt(hex, 16))))}`;
  // Cross-origin Electron and development connections use the existing core
  // transport, without ever allowing a URL carrying authority into HTTP cache.
  const sameOrigin = Reflect.get(globalThis, "location")?.origin === url.origin;
  const request = coreFetch(sameOrigin ? url : authenticatedUrl(url.href, connection.token), {
    integrity, redirect: "error", cache: sameOrigin ? "default" : "no-store",
    ...(sameOrigin ? { headers: { Authorization: `Bearer ${connection.token}` } } : {}),
  }).then(async response => {
    if (!response.ok) throw new Error("Could not load app libraries. Reload the app to try again.");
    return response.text();
  }).finally(() => libraryRequests.delete(url.href));
  libraryRequests.set(url.href, request);
  return request;
}

export async function designAssetsPath(connection: CoreConnection, signal?: AbortSignal) {
  return (await requestJson(connection, designAssetsHttp, [], undefined, "Could not load the design editor", { signal })).path;
}

export async function openRuntimeApp(connection: CoreConnection, id: string, app: RuntimeApp, theme: "light" | "dark", signal?: AbortSignal) {
  const view = await requestJson(connection, runtimeAppHttp.open, [id], { app, theme }, "Could not open app", { signal });
  return { ...view, url: new URL(view.path, connection.httpOrigin).href };
}
export function invokeRuntimeApp(connection: CoreConnection, id: string, token: string, call: RuntimeToolCall, signal: AbortSignal) {
  return requestJson(connection, runtimeAppHttp.invoke, [id], { token, call }, "App request failed", { signal });
}
export function closeRuntimeApp(connection: CoreConnection, id: string, token: string) {
  return requestJson(connection, runtimeAppHttp.close, [id], { token }, "Could not close app");
}

export async function createHtmlPreview(
  connection: CoreConnection,
  sessionId: string,
  html: string,
  signal?: AbortSignal,
): Promise<string> {
  const input = htmlPreviewCreateSchema.parse({ html });
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/html-previews`,
      connection.token,
    ),
    {
      method: "POST",
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    throw new Error(responseError(body, `Could not prepare HTML preview (${response.status})`));
  }
  const capability = htmlPreviewCapabilitySchema.parse(body);
  return new URL(capability.path, `${connection.httpOrigin}/`).toString();
}

export async function getReviewComparison(
  connection: CoreConnection,
  sessionId: string,
  request: ReviewDiffRequest,
  signal?: AbortSignal,
): Promise<ReviewComparison> {
  return requestJson(connection, reviewHttp.comparison, [sessionId], request, "Could not load changes", { signal });
}

export async function getReviewPullRequest(
  connection: CoreConnection,
  sessionId: string,
  request: ReviewPullRequestRequest,
  signal?: AbortSignal,
): Promise<ReviewPullRequestResult> {
  return requestJson(connection, reviewHttp.pullRequest, [sessionId], request,
    "Could not find this branch's pull request", { signal });
}

export async function getReviewFileDiff(
  connection: CoreConnection,
  sessionId: string,
  request: ReviewFileDiffRequest,
  signal?: AbortSignal,
): Promise<ReviewDiff> {
  return requestJson(connection, reviewHttp.fileDiff, [sessionId], request, "Could not load this file", { signal });
}

export async function designComments(
  connection: CoreConnection, sessionId: string, input: DesignCommentsInput, signal?: AbortSignal,
): Promise<DesignCommentsResult> {
  return requestJson(connection, designCommentsHttp, [sessionId], input, "Could not open design comments", { signal });
}

export async function listReviewComments(
  connection: CoreConnection,
  sessionId: string,
  repoPath: string,
  branch: string,
  signal?: AbortSignal,
): Promise<ReviewComment[]> {
  return requestJson(connection, reviewHttp.list, [sessionId], { repoPath, branch }, "Could not load review comments", { signal });
}

export async function createReviewComment(
  connection: CoreConnection,
  sessionId: string,
  input: ReviewCommentCreate,
): Promise<ReviewComment> {
  return requestJson(connection, reviewHttp.create, [sessionId], input, "Could not save review comment");
}

export async function createReviewReply(
  connection: CoreConnection,
  sessionId: string,
  commentId: string,
  input: ReviewMessageCreate,
): Promise<ReviewComment> {
  return requestJson(connection, reviewHttp.reply, [sessionId, commentId], input, "Could not save review reply");
}

export async function sendReviewComments(
  connection: CoreConnection,
  sessionId: string,
  input: ReviewSetSendRequest,
): Promise<ReviewSet> {
  return requestJson(connection, reviewHttp.send, [sessionId], input, "Could not send review comments");
}

export async function exportReviewComments(
  connection: CoreConnection,
  sessionId: string,
  input: ReviewCommentExportRequest,
): Promise<ReviewCommentExport> {
  return requestJson(connection, reviewHttp.export, [sessionId], input, "Could not export review comments");
}

export async function updateReviewComment(
  connection: CoreConnection,
  sessionId: string,
  commentId: string,
  input: ReviewCommentUpdate,
): Promise<ReviewComment> {
  return requestJson(connection, reviewHttp.update, [sessionId, commentId], input, "Could not update review comment");
}

export async function updateReviewCommentStatuses(
  connection: CoreConnection,
  sessionId: string,
  input: ReviewCommentBatchStatus,
): Promise<ReviewComment[]> {
  return requestJson(connection, reviewHttp.status, [sessionId], input, "Could not update review comments");
}

export async function deleteReviewComment(
  connection: CoreConnection,
  sessionId: string,
  commentId: string,
): Promise<void> {
  return requestJson(connection, reviewHttp.delete, [sessionId, commentId], undefined, "Could not delete review comment");
}

export async function renameSessionFile(
  connection: CoreConnection,
  sessionId: string,
  path: string,
  name: string,
): Promise<CanvasFileEntry> {
  return requestJson(connection, fileHttp.rename, [sessionId], { path, name }, "Could not rename item");
}

export async function deleteSessionFile(
  connection: CoreConnection,
  sessionId: string,
  path: string,
): Promise<void> {
  return requestJson(connection, fileHttp.delete, [sessionId], { path }, "Could not delete item");
}

export async function writeSessionFile(
  connection: CoreConnection,
  sessionId: string,
  update: CanvasFileWriteRequest,
  signal?: AbortSignal,
): Promise<CanvasTextFileContent> {
  return requestJson(connection, fileHttp.write, [sessionId], update, "Could not save file", { signal });
}

/** Save only the changed parts of a file; the reply leaves out the text the caller already has. */
export async function patchSessionFile(
  connection: CoreConnection,
  sessionId: string,
  patch: CanvasFilePatchRequest,
  signal?: AbortSignal,
): Promise<CanvasFileSaved> {
  return requestJson(connection, fileHttp.patch, [sessionId], patch, "Could not save file", { signal });
}

export async function markSessionViewed(
  connection: CoreConnection,
  sessionId: string,
): Promise<void> {
  return markSession(connection, sessionHttp.viewed, sessionId, "Could not mark conversation as viewed");
}

export async function markSessionUnread(
  connection: CoreConnection,
  sessionId: string,
): Promise<void> {
  return markSession(connection, sessionHttp.unread, sessionId, "Could not mark conversation as unread");
}

/** Clear every chat's own `/display` choice so each device's default display mode applies. */
export async function resetChatDisplayModes(connection: CoreConnection): Promise<number> {
  const endpoint = sessionHttp.resetDisplay;
  const response = await endpointFetch(connection, endpoint, [], undefined);
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, `Could not reset chat display modes (${response.status})`));
  const cleared = endpoint.result.safeParse(body).data?.cleared;
  if (typeof cleared !== "number") throw new Error("Unexpected response while resetting chat display modes");
  return cleared;
}

export async function markSessionTemporary(
  connection: CoreConnection,
  sessionId: string,
): Promise<void> {
  return markSession(connection, sessionHttp.temporary, sessionId, "Could not make conversation temporary");
}

export async function deleteSession(connection: CoreConnection, sessionId: string): Promise<void> {
  return acknowledge(connection, sessionHttp.delete, [sessionId], undefined, "Could not delete session");
}

export async function searchChats(
  connection: CoreConnection,
  query: string,
): Promise<ChatSearchResult[]> {
  const url = new URL("/app/chats/search", connection.httpOrigin);
  url.searchParams.set("query", query);
  const response = await coreFetch(authenticatedUrl(url.toString(), connection.token));
  if (!response.ok) {
    throw new Error(`Could not search chats (${response.status})`);
  }
  return chatSearchResponseSchema.parse(await response.json()).results;
}

export async function createProject(connection: CoreConnection, input: ProjectCreate): Promise<Project> {
  return requestJson(connection, projectHttp.create, [], input, "Could not create project");
}

export async function createProjectThread(connection: CoreConnection, id: string, input: ProjectThreadCreate): Promise<ProjectThread> {
  return requestJson(connection, projectHttp.thread, [id], input, "Could not create thread");
}

export async function readProjectFile(connection: CoreConnection, id: string, file: "instructions" | "plan"): Promise<UserInfoFile> {
  if (file !== "instructions" && file !== "plan") throw new Error("Unknown project file");
  return requestJson(connection, projectHttp[file], [id], undefined, `Could not load project ${file}`);
}

export async function updateProjectInstructions(connection: CoreConnection, id: string, input: UserInfoFileUpdate): Promise<UserInfoFile> {
  return requestJson(connection, projectHttp.update, [id], input, "Could not save project instructions");
}

export async function moveProjectUp(connection: CoreConnection, id: string): Promise<Project> {
  return requestJson(connection, projectHttp.moveUp, [id], undefined, "Could not move project up");
}

export async function renameProject(connection: CoreConnection, id: string, name: string): Promise<Project> {
  return requestJson(connection, projectHttp.rename, [id], { name }, "Could not rename project");
}

export async function setProjectSnoozedTill(connection: CoreConnection, id: string, snoozedTill: number | null): Promise<Project> {
  return requestJson(connection, projectHttp.snooze, [id], { snoozedTill }, "Could not update project snooze");
}

export async function setProjectArchived(connection: CoreConnection, id: string, archived: boolean): Promise<Project> {
  return requestJson(connection, projectHttp.archive, [id], { archived }, `Could not ${archived ? "archive" : "restore"} project`);
}

export async function createAutomation(
  connection: CoreConnection,
  input: AutomationCreate,
): Promise<Automation> {
  return requestJson(connection, automationHttp.create, [], input, "Could not create automation");
}

export async function updateAutomation(
  connection: CoreConnection,
  id: string,
  input: AutomationUpdate,
  revision: number,
): Promise<Automation> {
  return requestJson(connection, automationHttp.update, [id], input, "Could not update automation", {
    headers: { "If-Match": `"${revision}"` },
  });
}

export async function deleteAutomation(
  connection: CoreConnection,
  id: string,
  revision: number,
): Promise<void> {
  return requestJson(connection, automationHttp.delete, [id], undefined, "Could not delete automation", {
    headers: { "If-Match": `"${revision}"` },
  });
}

export async function runAutomation(
  connection: CoreConnection,
  id: string,
  revision: number,
  inputArguments?: Record<string, unknown>,
): Promise<AutomationRun> {
  const { run } = automationHttp;
  const requestBody = inputArguments === undefined ? undefined
    : JSON.stringify(run.body.parse({ arguments: inputArguments }));
  const response = await coreFetch(
    authenticatedUrl(connection.httpOrigin + run.path(id), connection.token),
    { method: run.method, headers: { "If-Match": `"${revision}"` }, ...(requestBody === undefined ? {} : { body: requestBody }) },
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, `Could not run automation (${response.status})`));
  return run.result.parse(body);
}

export async function listPiSessionImports(connection: CoreConnection): Promise<PiSessionImportCandidate[]> {
  const response = await coreFetch(authenticatedUrl(`${connection.httpOrigin}/app/sessions/import/pi`, connection.token));
  if (!response.ok) throw new Error(`Could not load Pi chats (${response.status})`);
  return piSessionImportCandidatesSchema.parse(await response.json());
}

export async function importPiSessions(
  connection: CoreConnection,
  ids?: readonly string[],
): Promise<PiSessionImportResult> {
  const response = await coreFetch(
    authenticatedUrl(`${connection.httpOrigin}/app/sessions/import/pi`, connection.token),
    { method: "POST", body: JSON.stringify(piSessionImportRequestSchema.parse({ ids })) },
  );
  if (!response.ok) {
    throw new Error(`Could not import Pi chats (${response.status})`);
  }
  return piSessionImportResultSchema.parse(await response.json());
}

export function listChatSubscriptions(connection: CoreConnection, sessionId: string, signal?: AbortSignal) {
  return requestJson(connection, sessionHttp.subscriptions, [sessionId], undefined, "Could not load watches", { signal });
}

export function pauseChatSubscription(connection: CoreConnection, sessionId: string, input: import("@promi/protocol").PauseSubscription) {
  return requestJson(connection, sessionHttp.pauseSubscription, [sessionId], input, "Could not pause this watch", {
    headers: { "Content-Type": "application/json" },
  });
}

export async function listDeferredWaits(
  connection: CoreConnection,
  sessionId: string,
): Promise<DeferredWaitListResponse> {
  return requestJson(connection, sessionHttp.waits, [sessionId], undefined, "Could not load scheduled returns");
}

/** A delivery already under way may finish; cancelling a repeat prevents later returns. */
export async function cancelDeferredWait(
  connection: CoreConnection,
  sessionId: string,
  id: string,
): Promise<DeferredWaitCancelResult> {
  return requestJson(connection, sessionHttp.cancelWait, [sessionId], { id }, "Could not cancel scheduled return", {
    headers: { "Content-Type": "application/json" },
  });
}

export async function fetchChatDetails(
  connection: CoreConnection,
  sessionId: string,
  signal?: AbortSignal,
): Promise<ChatDetails> {
  return requestStrictJson(connection, sessionHttp.details, [sessionId], undefined, "Could not load chat details", signal);
}

export async function fetchSessionTrajectory(
  connection: CoreConnection,
  sessionId: string,
  signal?: AbortSignal,
  onResponse?: (profile: CoreResponseProfile) => void,
): Promise<SessionTrajectory> {
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/trajectory`,
      connection.token,
    ),
    signal ? { signal } : undefined,
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;
    throw new Error(
      typeof body?.error === "string" ? body.error : `Could not load conversation (${response.status})`,
    );
  }
  const bodyAt = performance.now();
  const body: unknown = await response.json();
  const validationAt = performance.now();
  const trajectory = sessionTrajectorySchema.parse(body);
  onResponse?.({ ...responseProfile(response), bodyReadMs: validationAt - bodyAt,
    validationMs: performance.now() - validationAt });
  return trajectory;
}

export async function fetchSessionHistory(
  connection: CoreConnection,
  sessionId: string,
  query: { before?: string; limit?: number } = {},
): Promise<SessionHistory> {
  const params = new URLSearchParams();
  if (query.before) params.set("before", query.before);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  const suffix = params.size > 0 ? `?${params}` : "";
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/history${suffix}`,
      connection.token,
    ),
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;
    throw new Error(
      typeof body?.error === "string" ? body.error : `Could not load earlier messages (${response.status})`,
    );
  }
  return sessionHistorySchema.parse(await response.json());
}

export async function fetchCompactionSummary(
  connection: CoreConnection,
  sessionId: string,
  markerId: string,
): Promise<CompactionSummary> {
  return requestStrictJson(connection, sessionHttp.compaction, [sessionId, markerId], undefined, "Could not load the compaction summary");
}

export async function listCommands(connection: CoreConnection, sessionId: string): Promise<AppCommand[]> {
  return requestStrictJson(connection, commandHttp.list, [sessionId], undefined, "Could not list commands");
}

export async function listCommandCompletions(
  connection: CoreConnection,
  sessionId: string,
  command: string,
  prefix: string,
  signal?: AbortSignal,
): Promise<AppCommandCompletion[]> {
  return requestStrictJson(connection, commandHttp.completions, [sessionId], { command, prefix }, "Could not list command options", signal);
}

/** Trigger characters for the chat's composer autocomplete, such as `@` for file mentions. */
export function getComposerAutocomplete(
  connection: CoreConnection,
  sessionId: string,
  signal?: AbortSignal,
): Promise<ComposerAutocomplete> {
  return requestStrictJson(connection, commandHttp.autocomplete, [sessionId], undefined, "Could not load composer suggestions", signal);
}

export function listComposerSuggestions(
  connection: CoreConnection,
  sessionId: string,
  input: ComposerSuggestionRequest,
  signal?: AbortSignal,
): Promise<ComposerSuggestions> {
  return requestStrictJson(connection, commandHttp.suggestions, [sessionId], input, "Could not load composer suggestions", signal);
}

export function completeComposerSuggestion(
  connection: CoreConnection,
  sessionId: string,
  input: ComposerCompletionRequest,
): Promise<ComposerCompletion> {
  return requestStrictJson(connection, commandHttp.complete, [sessionId], input, "Could not apply the suggestion");
}

export async function submitSessionMessage(
  connection: CoreConnection,
  sessionId: string,
  text: string,
  images: readonly SessionImage[],
): Promise<void> {
  const input = sessionHttp.submit.body.parse({ text, images, ...browserMessageTimezone() });
  return acknowledge(connection, sessionHttp.submit, [sessionId], input, "Could not send message",
    { signal: AbortSignal.timeout(CORE_TURN_TIMEOUT_MS) });
}

export async function sendQueuedMessages(connection: CoreConnection, sessionId: string, ids: readonly string[]): Promise<void> {
  return acknowledge(connection, sessionHttp.send, [sessionId], sessionHttp.send.body.parse({ ids }),
    "Could not send queued messages", { statusError: true });
}

export async function reorderPendingWork(
  connection: CoreConnection,
  sessionId: string,
  ids: readonly string[],
): Promise<void> {
  return acknowledge(connection, sessionHttp.order, [sessionId], sessionHttp.order.body.parse({ ids }),
    "Could not reorder pending work", { statusError: true });
}

export async function editQueuedMessage(connection: CoreConnection, sessionId: string, id: string, input: QueuedMessageEdit): Promise<void> {
  return acknowledge(connection, sessionHttp.edit, [sessionId, id], sessionHttp.edit.body.parse(input),
    "Could not edit pending message", { statusError: true });
}

export async function removeQueuedMessage(connection: CoreConnection, sessionId: string, id: string): Promise<void> {
  return acknowledge(connection, sessionHttp.remove, [sessionId, id], undefined,
    "Could not remove pending work", { statusError: true });
}

export async function interruptSession(
  connection: CoreConnection,
  sessionId: string,
  text: string,
  images: readonly SessionImage[] = [],
): Promise<void> {
  const input = sessionHttp.interrupt.body.parse({ text, images, ...browserMessageTimezone() });
  return acknowledge(connection, sessionHttp.interrupt, [sessionId], input, "Could not interrupt operation");
}

export async function rewindSession(
  connection: CoreConnection,
  sessionId: string,
  messageId: string,
): Promise<string> {
  const result = await requestJson(connection, sessionHttp.rewind, [sessionId], { messageId }, "Could not rewind conversation");
  return result.text;
}

/** Explicit attachment-aware rewind. The legacy text-only helper refuses images. */
export async function rewindSessionInput(
  connection: CoreConnection,
  sessionId: string,
  messageId: string,
) {
  return requestJson(connection, sessionHttp.rewind, [sessionId], { messageId, retainImages: true }, "Could not rewind conversation");
}

export async function replaySession(
  connection: CoreConnection,
  sessionId: string,
  messageId: string,
  model: { provider: string; id: string },
): Promise<void> {
  return acknowledge(connection, sessionHttp.replay, [sessionId], { messageId, model }, "Could not replay conversation");
}

/** Remove one link from a chat's list; the stored list is the source of truth, so an unknown uri is a no-op. */
export async function removeChatResource(connection: CoreConnection, sessionId: string, uri: string): Promise<void> {
  return acknowledge(connection, sessionHttp.removeResource, [sessionId], { uri }, "Could not remove the link", { statusError: true });
}

export async function updateChat(
  connection: CoreConnection,
  sessionId: string,
  update: ChatUpdate,
): Promise<void> {
  return acknowledge(connection, sessionHttp.update, [sessionId], update, "Could not update chat");
}

export async function addTrustedDirectory(
  connection: CoreConnection,
  path: string,
  access: TrustedDirectoryAccess = "read-write",
): Promise<FilesystemAccess> {
  return requestJson(connection, fileHttp.trust, [], { path, access }, "Could not add trusted directory");
}

export async function removeTrustedDirectory(
  connection: CoreConnection,
  path: string,
): Promise<FilesystemAccess> {
  return requestJson(connection, fileHttp.untrust, [], { path, access: "read-write" }, "Could not remove trusted directory");
}

export async function modifyChatTrustedDirectories(
  connection: CoreConnection,
  sessionId: string,
  mutation: TrustedDirectoryMutation,
): Promise<ChatMetadata> {
  return requestJson(connection, fileHttp.chatTrust, [sessionId], mutation, "Could not update chat directories");
}

/** Save original bytes; this request does not submit a message or start a turn. */
export async function uploadChatFile(connection: CoreConnection, sessionId: string, file: File): Promise<ChatUpload> {
  const url = authenticatedUrl(`${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/uploads`, connection.token);
  const response = await coreFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-Promi-Upload-Name": encodeURIComponent(file.name.slice(0, 255).replace(/[\uD800-\uDFFF]/gu, "_")) },
    body: file,
  }, 120_000);
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, `Could not attach the file (${response.status})`));
  return chatUploadSchema.parse(body);
}

export async function updateConfig(
  connection: CoreConnection,
  update: ProductConfigUpdate,
): Promise<ProductConfigState> {
  return requestJson(connection, settingsHttp.updateConfig, [], update, "Could not update settings");
}

export async function fetchSecuritySettings(connection: CoreConnection): Promise<SecuritySettingsState> {
  return policyRequest(connection, securityHttp.policies, [], undefined, "Could not load security policies");
}

export async function updateSecurityPolicies(connection: CoreConnection, update: ToolPolicyState): Promise<ToolPolicyState> {
  return policyRequest(connection, securityHttp.save, [], securityHttp.save.body.parse(update), "Could not save security policies");
}

/** Decide a pretend tool call without running it. Judge rules call the classifier. */
export async function testSecurity(connection: CoreConnection, input: ToolPolicyTest, signal?: AbortSignal): Promise<ToolPolicyDecision> {
  return policyRequest(connection, securityHttp.test, [], securityHttp.test.body.parse(input), "Could not test this call", signal);
}

/** Classifier models available to judge rules, as provider/id. Empty when no chat is open. */
export async function fetchSecurityClassifiers(connection: CoreConnection): Promise<string[]> {
  const result = await policyRequest(connection, securityHttp.classifiers, [], undefined, "Could not list judge models");
  return result.classifiers;
}

export async function fetchChatSecurity(connection: CoreConnection, chatId: string): Promise<ChatToolPolicyOverrides> {
  return policyRequest(connection, securityHttp.chat, [chatId], undefined, "Could not load this chat's security settings");
}

export async function updateChatSecurity(
  connection: CoreConnection,
  chatId: string,
  update: Pick<ChatToolPolicyOverrides, "revision" | "policies">,
): Promise<ChatToolPolicyOverrides> {
  // Send the whole update so the host can check existence before rejecting unexpected fields.
  return policyRequest(connection, securityHttp.saveChat, [chatId], update, "Could not save this chat's security settings");
}

export async function fetchUserInfo(connection: CoreConnection): Promise<UserInfoFile> {
  const response = await endpointFetch(connection, settingsHttp.userInfo, [], undefined);
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new CoreHttpError(responseError(body, `Could not load your preferences (${response.status})`), response.status);
  return settingsHttp.userInfo.result.parse(body);
}

export async function updateUserInfo(
  connection: CoreConnection,
  update: UserInfoFileUpdate,
): Promise<UserInfoFile> {
  return requestJson(connection, settingsHttp.updateUserInfo, [], update, "Could not save your preferences");
}

export async function fetchSkillDocument(connection: CoreConnection, id: string, update?: SkillDocumentUpdate): Promise<SkillDocument> {
  return update
    ? requestJson(connection, settingsHttp.saveSkill, [id], update, "Could not save SKILL.md")
    : requestJson(connection, settingsHttp.skillDocument, [id], undefined, "Could not open SKILL.md", { cache: "no-store" });
}

export async function updateSkill(
  connection: CoreConnection,
  id: string,
  update: SkillUpdate,
): Promise<SkillState> {
  return requestJson(connection, settingsHttp.updateSkill, [id], update, "Could not update skill");
}

export async function reloadApp(connection: CoreConnection): Promise<number> {
  const response = await coreFetch(
    authenticatedUrl(`${connection.httpOrigin}/app/reload`, connection.token),
    { method: "POST" },
    PLUGIN_CHANGE_TIMEOUT_MS,
  );
  const body = await response.json().catch(() => undefined);
  if (!response.ok) {
    throw new Error(responseError(body, `Could not reload Promi (${response.status})`));
  }
  return appReloadResultSchema.parse(body).reloaded;
}

/** Set an unreadable settings file aside, start it again from defaults, and reload. */
export async function resetUnreadableSettingsFile(
  connection: CoreConnection,
  file: UnreadableSettingsFile["file"],
): Promise<number> {
  const response = await coreFetch(
    authenticatedUrl(`${connection.httpOrigin}/app/settings-files/${file}/reset`, connection.token),
    { method: "POST" },
    PLUGIN_CHANGE_TIMEOUT_MS,
  );
  const body = await response.json().catch(() => undefined);
  if (!response.ok) {
    throw new Error(responseError(body, `Could not reset the settings file (${response.status})`));
  }
  return appReloadResultSchema.parse(body).reloaded;
}

export async function updatePlugin(
  connection: CoreConnection,
  id: string,
  update: PluginUpdate,
): Promise<PluginState> {
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/plugins/${encodeURIComponent(id)}`,
      connection.token,
    ),
    {
      method: "PATCH",
      body: JSON.stringify(update),
    },
    // A plugin change waits for running chats to finish before it applies.
    PLUGIN_CHANGE_TIMEOUT_MS,
  );
  const body = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = body as { error?: unknown } | undefined;
    throw new Error(
      typeof error?.error === "string"
        ? error.error
        : `Could not update plugin (${response.status})`,
    );
  }
  return pluginStateSchema.parse(body);
}

/** Prepare, activate, roll back, remove, or inspect plugins built in this profile. */
export async function runPluginLifecycle(
  connection: CoreConnection,
  request: PluginLifecycleRequest,
): Promise<unknown> {
  const parsed = pluginLifecycleRequestSchema.parse(request);
  const response = await coreFetch(
    authenticatedUrl(`${connection.httpOrigin}/app/plugins/lifecycle`, connection.token),
    { method: "POST", body: JSON.stringify(parsed) },
    parsed.action === "inspect" ? CORE_HTTP_TIMEOUT_MS : PLUGIN_CHANGE_TIMEOUT_MS,
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = body as { error?: unknown } | undefined;
    throw new Error(typeof error?.error === "string" ? error.error : `Plugin operation failed (${response.status})`);
  }
  return body;
}

/** UI contributions of enabled plugins (plugin host API 2). */
export async function listPluginContributions(connection: CoreConnection, signal?: AbortSignal): Promise<PluginContribution[]> {
  return (await requestJson(connection, pluginHttp.contributions, [], undefined, "Could not list plugin contributions", { signal })).contributions;
}

/** Enabled speech-to-text plugins. The composer offers dictation only when there is one. */
/** Composer buttons from enabled plugins, in display order. */
export async function listComposerActions(connection: CoreConnection, signal?: AbortSignal): Promise<ComposerAction[]> {
  return (await requestJson(connection, pluginHttp.actions, [], undefined, "Could not load composer actions", { signal })).actions;
}

/** Uploading a five-minute recording or a large file and waiting for the plugin can take a while. */
const COMPOSER_ACTION_HTTP_TIMEOUT_MS = 150_000;

/**
 * Run one composer action with what the composer collected and the current draft. Nothing is
 * added to the chat; the caller applies the returned text. Aborting the signal stops the tool.
 */
export async function runComposerAction(
  connection: CoreConnection,
  sessionId: string,
  action: Pick<ComposerAction, "plugin" | "id">,
  request: ComposerActionRun,
  signal?: AbortSignal,
): Promise<ComposerActionOutcome> {
  const path = `/app/sessions/${encodeURIComponent(sessionId)}/composer-actions/${encodeURIComponent(action.plugin)}/${encodeURIComponent(action.id)}`;
  const response = await coreFetch(
    authenticatedUrl(`${connection.httpOrigin}${path}`, connection.token),
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), ...(signal ? { signal } : {}) },
    COMPOSER_ACTION_HTTP_TIMEOUT_MS,
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new CoreHttpError(responseError(body, `That didn't work (${response.status})`), response.status);
  return composerActionOutcomeSchema.parse(body);
}

export async function downloadVoxNexus(connection: CoreConnection, selection: VoxNexusDownload, signal: AbortSignal): Promise<void> {
  const response = await coreFetch(authenticatedUrl(connection.httpOrigin + VOXNEXUS_DOWNLOAD_PATH, connection.token), {
    method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(voxNexusDownloadSchema.parse(selection)),
  }, 510_000);
  if (!response.ok) throw new Error(responseError(await response.json().catch(() => undefined), "Could not download VoxNexus."));
}

export async function voxNexusProgress(connection: CoreConnection, signal: AbortSignal) {
  const response = await coreFetch(authenticatedUrl(connection.httpOrigin + VOXNEXUS_DOWNLOAD_PATH, connection.token), { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Could not check download progress.");
  return voxNexusProgressSchema.parse(await response.json());
}

/** Send only the four known model files, in fixed order, never client paths. */
export async function importVoxNexus(connection: CoreConnection, files: readonly File[]): Promise<void> {
  const parts = VOXNEXUS_FILES.map(({ name, bytes }) => {
    const file = files.find(item => item.name === name);
    if (!file || file.size !== bytes) throw new Error(`Choose the four offline-int8 files together. Check ${name}.`);
    return file;
  });
  const response = await coreFetch(authenticatedUrl(`${connection.httpOrigin}${VOXNEXUS_PATH}`, connection.token),
    { method: "POST", body: new Blob(parts, { type: "application/octet-stream" }) }, 330_000);
  if (!response.ok) throw new Error(responseError(await response.json().catch(() => undefined), "Could not import VoxNexus."));
}

/** Plugins the user allowed to send messages from the composer. */
export async function listComposerSendApprovals(connection: CoreConnection, signal?: AbortSignal): Promise<Array<{ plugin: string; approvedAt: string }>> {
  const response = await coreFetch(
    authenticatedUrl(`${connection.httpOrigin}/app/plugins/composer-send-approvals`, connection.token),
    signal ? { signal } : {},
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, `Could not load send access (${response.status})`));
  const approvals = (body as { approvals?: unknown } | undefined)?.approvals;
  if (!Array.isArray(approvals)) throw new Error("Unexpected send access response");
  return approvals.flatMap((item: unknown) => {
    const record = item as { plugin?: unknown; approvedAt?: unknown } | null;
    return record && typeof record.plugin === "string" && typeof record.approvedAt === "string" ? [{ plugin: record.plugin, approvedAt: record.approvedAt }] : [];
  });
}

/** Allow (or stop allowing) a plugin's composer actions to send messages as the user. */
export async function setComposerSendAllowed(connection: CoreConnection, plugin: string, allowed: boolean): Promise<void> {
  const response = await coreFetch(
    authenticatedUrl(`${connection.httpOrigin}/app/plugins/composer-send-approvals/${encodeURIComponent(plugin)}`, connection.token),
    { method: allowed ? "POST" : "DELETE" },
  );
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    throw new Error(responseError(body, `Could not change send access (${response.status})`));
  }
}

/** Voices enabled plugins offer for voice mode, in plugin order. */
export async function listSpeechOutputs(connection: CoreConnection, signal?: AbortSignal): Promise<SpeechOutput[]> {
  return (await requestJson(connection, pluginHttp.voices, [], undefined, "Could not load voices", { signal })).outputs;
}

/** The first sentence may wait for the plugin to download and load its model. */
const SPEECH_HTTP_TIMEOUT_MS = 150_000;
const SPEECH_PREPARE_HTTP_TIMEOUT_MS = 660_000;

/**
 * Say one sentence with a plugin's voice and return its WAV (16-bit mono PCM) with how long the
 * core spent, or, for empty `text`, get the voice ready and return no audio. Aborting the signal
 * stops the plugin's tool.
 */
export async function synthesizeSpeech(
  connection: CoreConnection,
  sessionId: string,
  output: Pick<SpeechOutput, "plugin" | "id">,
  text: string,
  signal?: AbortSignal,
): Promise<{ audio: ArrayBuffer | undefined; serverMs: number | undefined }> {
  const path = `/app/sessions/${encodeURIComponent(sessionId)}/speech/${encodeURIComponent(output.plugin)}/${encodeURIComponent(output.id)}`;
  const response = await coreFetch(
    authenticatedUrl(`${connection.httpOrigin}${path}`, connection.token),
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), ...(signal ? { signal } : {}) },
    text.trim() ? SPEECH_HTTP_TIMEOUT_MS : SPEECH_PREPARE_HTTP_TIMEOUT_MS,
  );
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    throw new CoreHttpError(responseError(body, `Couldn't speak (${response.status})`), response.status);
  }
  const timing = /tool;dur=(\d+(?:\.\d+)?)/u.exec(response.headers.get("server-timing") ?? "")?.[1];
  const serverMs = timing === undefined ? undefined : Number(timing);
  return { audio: response.status === 204 ? undefined : await response.arrayBuffer(), serverMs };
}

/**
 * Tells the core that voice mode turned on or off in a chat, so its next prompt tells the model to
 * reply for listening (or to stop). `keepalive` lets the request finish while the page closes.
 */
export async function setVoiceMode(
  connection: CoreConnection,
  sessionId: string,
  on: boolean,
  options: { readonly keepalive?: boolean } = {},
): Promise<void> {
  const response = await coreFetch(
    authenticatedUrl(`${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/voice-mode`, connection.token),
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on }), ...(options.keepalive ? { keepalive: true } : {}) },
  );
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    throw new CoreHttpError(responseError(body, `Couldn't update voice mode (${response.status})`), response.status);
  }
}

/** App-wide stylesheets of enabled plugins, in load order. */
export async function listPluginStylesheets(connection: CoreConnection, signal?: AbortSignal): Promise<PluginStylesheet[]> {
  return (await requestJson(connection, pluginHttp.stylesheets, [], undefined, "Could not list plugin styles", { signal })).stylesheets;
}

/** One enabled plugin's stylesheet text, checked by core to reference no external resources. */
export async function readPluginStylesheet(connection: CoreConnection, plugin: string, signal?: AbortSignal): Promise<PluginStylesheetEntry> {
  return requestJson(connection, pluginHttp.stylesheet, [plugin], undefined, "Could not load plugin styles", { signal });
}

/**
 * A contribution's entry document. Read only for inspection; open it through the user-approved plugin-page capability transport.
 * Never execute it in srcDoc (which inherits app CSP) or give it app credentials.
 */
export async function readPluginContributionEntry(
  connection: CoreConnection,
  plugin: string,
  id: string,
  signal?: AbortSignal,
): Promise<PluginContributionEntry> {
  return requestJson(connection, pluginHttp.entry, [plugin, id], undefined, "Could not load the plugin view", { signal });
}

/** Where an enabled plugin's thread panel file is for one chat, and whether it exists yet. */
export async function resolvePluginPanelFile(
  connection: CoreConnection,
  sessionId: string,
  plugin: string,
  id: string,
  signal?: AbortSignal,
): Promise<PluginPanelFile> {
  return requestJson(connection, pluginHttp.panel, [sessionId, plugin, id], undefined, "Could not open the plugin panel", { signal });
}

export async function openMcpAppView(connection: CoreConnection, sessionId: string, appId: string, signal?: AbortSignal) {
  const response = await coreFetch(authenticatedUrl(
    `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/mcp-apps/${encodeURIComponent(appId)}/view`, connection.token,
  ), { method: "POST", signal });
  if (!response.ok) throw new Error("This app is no longer available.");
  const view = mcpAppViewSchema.parse(await response.json());
  return { ...view, url: new URL(view.path, connection.httpOrigin).href };
}

async function postMcpAppView(connection: CoreConnection, sessionId: string, appId: string,
  action: "request" | "view/close", body: McpAppRequest | { viewToken: string }, signal?: AbortSignal): Promise<unknown> {
  const endpoint = `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/mcp-apps/${encodeURIComponent(appId)}/${action}?contract=${PROMI_APP_CONTRACT_VERSION}`;
  const response = await coreFetch(endpoint, { method: "POST", signal, headers: {
    "Content-Type": "application/json", Authorization: `Bearer ${connection.token}`,
  }, body: JSON.stringify(body) }, 125_000);
  const value: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(value, "The app request could not complete."));
  return value;
}

export function requestMcpApp(connection: CoreConnection, sessionId: string, appId: string, request: McpAppRequest, signal: AbortSignal) {
  return postMcpAppView(connection, sessionId, appId, "request", request, signal);
}

export async function closeMcpAppView(connection: CoreConnection, sessionId: string, appId: string, viewToken: string) {
  await postMcpAppView(connection, sessionId, appId, "view/close", { viewToken });
}

/** Close an MCP App the user closed in a chat's canvas; `closed` is false when it had already ended. */
export async function closeMcpApp(
  connection: CoreConnection,
  sessionId: string,
  appId: string,
): Promise<{ closed: boolean }> {
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/mcp-apps/${encodeURIComponent(appId)}/close`,
      connection.token,
    ),
    { method: "POST" },
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, `Could not close the MCP App (${response.status})`));
  return { closed: Boolean((body as { closed?: unknown } | undefined)?.closed) };
}

/** Tell the core a canvas showed a presented item, so windows that open later leave it closed. */
export async function markCanvasPresentationOpened(
  connection: CoreConnection,
  sessionId: string,
  presentationId: string,
): Promise<CanvasPresentationOpenedResult> {
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/canvas-presentations/${encodeURIComponent(presentationId)}/opened`,
      connection.token,
    ),
    { method: "POST" },
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, `Could not record the opened canvas item (${response.status})`));
  return canvasPresentationOpenedResultSchema.parse(body);
}

/** Plugins built in this profile with their live, previous and waiting copies. */
export async function inspectLocalPlugins(connection: CoreConnection): Promise<ManagedPlugin[]> {
  return pluginLifecycleInspectSchema.parse(await runPluginLifecycle(connection, { action: "inspect" })).plugins;
}

export async function refreshModelCatalog(
  connection: CoreConnection,
  input: ModelCatalogRefreshRequest = {},
): Promise<ModelCatalogRefreshResult> {
  const response = await coreFetch(authenticatedUrl(`${connection.httpOrigin}/app/models/refresh`, connection.token), {
    method: "POST", body: JSON.stringify(modelCatalogRefreshRequestSchema.parse(input)),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error("Could not refresh model lists. Another refresh may be running.");
  return modelCatalogRefreshResultSchema.parse(body);
}

export async function updateModelProvider(
  connection: CoreConnection,
  id: string,
  update: ModelProviderUpdate,
): Promise<ModelProviderState> {
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/models/providers/${encodeURIComponent(id)}`,
      connection.token,
    ),
    {
      method: "PATCH",
      body: JSON.stringify(update),
    },
  );
  const body = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = body as { error?: unknown } | undefined;
    throw new Error(
      typeof error?.error === "string"
        ? error.error
        : `Could not update model provider (${response.status})`,
    );
  }
  return modelProviderStateSchema.parse(body);
}

export async function selectModelProvider(
  connection: CoreConnection,
  id: string,
  modelId: string,
): Promise<ModelProviderState> {
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/models/providers/${encodeURIComponent(id)}/selection`,
      connection.token,
    ),
    { method: "POST", body: JSON.stringify({ modelId }) },
  );
  const body = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = body as { error?: unknown } | undefined;
    throw new Error(
      typeof error?.error === "string"
        ? error.error
        : `Could not select model (${response.status})`,
    );
  }
  return modelProviderStateSchema.parse(body);
}

export async function signOutMcpConnection(connection: CoreConnection, server: string, revision: string): Promise<void> {
  const url = authenticatedUrl(`${connection.httpOrigin}/app/connections/${encodeURIComponent(server)}/sign-out`, connection.token);
  const response = await coreFetch(url, { method: "POST", body: JSON.stringify({ revision }) }, PLUGIN_CHANGE_TIMEOUT_MS);
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, "Could not sign out of this service."));
  mcpSignInResultSchema.parse(body);
}

export async function updateMcpSignIn(connection: CoreConnection, server: string, request: McpSignInRequest, cardId?: string): Promise<McpSignInResult> {
  const url = authenticatedUrl(`${connection.httpOrigin}/app/connections/${encodeURIComponent(server)}/oauth`, connection.token);
  const response = await coreFetch(url, { method: "POST", body: JSON.stringify(cardId ? mcpSignInCardRequestSchema.parse({ cardId, request }) : mcpSignInRequestSchema.parse(request)) }, PLUGIN_CHANGE_TIMEOUT_MS);
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, "Could not update service sign-in."));
  return mcpSignInResultSchema.parse(body);
}

/** Retry the selected service using its existing credentials. */
export async function reconnectMcpServer(connection: CoreConnection, server: string, revision: string): Promise<void> {
  const url = authenticatedUrl(`${connection.httpOrigin}/app/connections/${encodeURIComponent(server)}/reconnect`, connection.token);
  const response = await coreFetch(url, { method: "POST", body: JSON.stringify(mcpReconnectRequestSchema.parse({ revision })) });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, "Could not reconnect this service."));
  mcpReconnectResultSchema.parse(body);
}

/** A revision requests immediate acknowledgement. Progress arrives on the settings resource. */
export async function updateMcpServerEnabled(connection: CoreConnection, server: string, enabled: boolean, revision?: string): Promise<{ enabled: boolean }> {
  const url = authenticatedUrl(`${connection.httpOrigin}/app/connections/${encodeURIComponent(server)}/enabled`, connection.token);
  const response = await coreFetch(url, { method: "POST", body: JSON.stringify(mcpServerEnabledRequestSchema.parse({ enabled, revision, background: !!revision })) }, revision ? CORE_HTTP_TIMEOUT_MS : PLUGIN_CHANGE_TIMEOUT_MS);
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, "Could not change the connection."));
  return mcpEnabledResultSchema.parse(body);
}

export async function respondToModelProviderOAuth(
  connection: CoreConnection,
  id: string,
  code: string,
): Promise<ModelProviderState> {
  const input = modelProviderOAuthResponseSchema.parse({ code });
  return modelProviderOAuthRequest(connection, id, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function cancelModelProviderOAuth(
  connection: CoreConnection,
  id: string,
): Promise<ModelProviderState> {
  return modelProviderOAuthRequest(connection, id, { method: "DELETE" });
}

async function modelProviderOAuthRequest(
  connection: CoreConnection,
  id: string,
  init: RequestInit,
): Promise<ModelProviderState> {
  const response = await coreFetch(
    authenticatedUrl(
      `${connection.httpOrigin}/app/models/providers/${encodeURIComponent(id)}/oauth`,
      connection.token,
    ),
    init,
  );
  const body = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = body as { error?: unknown } | undefined;
    throw new Error(
      typeof error?.error === "string"
        ? error.error
        : `Could not complete model provider sign-in (${response.status})`,
    );
  }
  return modelProviderStateSchema.parse(body);
}

export async function fetchMessageUiRegistry(connection: CoreConnection, signal?: AbortSignal): Promise<import("@promi/protocol").MessageUiRegistry> {
  const response = await coreFetch(authenticatedUrl(`${connection.httpOrigin}/app/message-ui`, connection.token), { ...(signal ? { signal } : {}) });
  const body: unknown = await response.json();
  if (!response.ok) throw new Error(messageUiError(body, "Could not load message UI components"));
  return messageUiRegistrySchema.parse(body);
}

export async function submitMessageUiAnswer(connection: CoreConnection, sessionId: string, answer: import("@promi/protocol").MessageUiAnswer): Promise<import("@promi/protocol").MessageUiSubmission> {
  const response = await coreFetch(authenticatedUrl(`${connection.httpOrigin}/app/sessions/${encodeURIComponent(sessionId)}/message-ui/answers`, connection.token), {
    method: "POST", body: JSON.stringify(messageUiAnswerSchema.parse(answer)),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(messageUiError(body, "Could not send this form reply"));
  return messageUiSubmissionSchema.parse(body);
}

function messageUiError(body: unknown, fallback: string): string {
  return typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" ? body.error : fallback;
}

export async function respondToInteraction(
  connection: CoreConnection,
  response: AppInteractionResponse,
): Promise<void> {
  const url = `${connection.httpOrigin}/app/interactions/${encodeURIComponent(response.interactionId)}/respond`;
  const result = await coreFetch(authenticatedUrl(url, connection.token), {
    method: "POST",
    // text/plain is intentionally a CORS-safelisted request header. The authenticated loopback
    // boundary validates the JSON body with Zod before it reaches the broker.
    body: JSON.stringify(response),
  });
  if (!result.ok) {
    const body = (await result.json().catch(() => undefined)) as { error?: unknown } | undefined;
    throw new Error(typeof body?.error === "string" ? body.error : `Could not complete interaction (${result.status})`);
  }
}

export function authenticatedUrl(input: string, token: string): string {
  const url = new URL(input);
  url.searchParams.set("token", token);
  // The core refuses changes from a client built for another contract version.
  url.searchParams.set("contract", String(PROMI_APP_CONTRACT_VERSION));
  return url.toString();
}

/**
 * Bound every loopback request so a living but wedged core reaches the renderer's reconnect path.
 */
function responseProfile(response: Response): CoreResponseProfile {
  const contentLength = response.headers.get("content-length");
  const parsedLength = contentLength === null ? Number.NaN : Number(contentLength);
  return {
    bytes: Number.isFinite(parsedLength) ? parsedLength : undefined,
    serverTiming: response.headers.get("server-timing") ?? undefined,
    traceId: response.headers.get("x-promi-trace") ?? undefined,
  };
}

/** @internal Shared generation-safe HTTP transport; never retries mutations. */
export async function coreFetch(input: string | URL, init: RequestInit = {}, timeoutMs = CORE_HTTP_TIMEOUT_MS): Promise<Response> {
  if (Reflect.has(globalThis, "document") && requiresRefresh && !["GET", "HEAD"].includes((init.method ?? "GET").toUpperCase())) {
    throw new RefreshRequiredError(PROMI_APP_CONTRACT_VERSION);
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch(input, {
      ...init,
      headers: generationHeaders(pageGeneration(), init.headers),
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
  } catch (error) {
    if (timeout.aborted && !init.signal?.aborted) {
      throw new Error("The request timed out while waiting for Promi. Another reply or task may still be running — try again in a moment.");
    }
    throw error;
  }
  await checkPasswordResponse(response);
  if (response.status === 409) {
    const stale = refreshRequiredSchema.safeParse(await response.clone().json().catch(() => undefined));
    if (stale.success) throw refreshRequired(stale.data.contract);
    // A host generation rejection is distinct from an ordinary revision conflict.
    // Read discovery to distinguish them; never replay the failed request.
    if (pageGeneration()) {
      const discovery = await fetch("/__promi/connection", { cache: "no-store", signal: timeout });
      await checkPasswordResponse(discovery);
      if (discovery.ok) assertPageGeneration(coreConnectionSchema.parse(await discovery.json()));
    }
  }
  return response;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

type RequestOptions = Pick<RequestInit, "signal" | "cache" | "headers">;

function endpointFetch<I, O, P extends string[]>(
  connection: CoreConnection, endpoint: HttpEndpoint<I, O, P>, ids: NoInfer<P>, input: NoInfer<I>, options?: RequestOptions,
): Promise<Response> {
  return coreFetch(authenticatedUrl(connection.httpOrigin + endpoint.path(...ids), connection.token), {
    method: endpoint.method, ...options,
    ...(endpoint.hasBody ? { body: JSON.stringify(input) } : {}),
  });
}

async function requestJson<I, O, P extends string[]>(
  connection: CoreConnection, endpoint: HttpEndpoint<I, O, P>, ids: NoInfer<P>, input: NoInfer<I>,
  failure: string, options?: RequestOptions,
): Promise<O> {
  const response = await endpointFetch(connection, endpoint, ids, endpoint.body.parse(input), options);
  const body: unknown = response.ok && endpoint.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(responseError(body, `${failure} (${response.status})`));
  return endpoint.result.parse(body);
}

/** Policy editors distinguish stale revisions from other failures by HTTP status. */
async function policyRequest<I, O, P extends string[]>(
  connection: CoreConnection, endpoint: HttpEndpoint<I, O, P>, ids: NoInfer<P>, input: NoInfer<I>,
  failure: string, signal?: AbortSignal,
): Promise<O> {
  const response = await endpointFetch(connection, endpoint, ids, input, { signal });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new CoreHttpError(responseError(body, failure), response.status);
  return endpoint.result.parse(body);
}

/** These reads surface malformed success JSON directly, including an aborted response body. */
async function requestStrictJson<I, O, P extends string[]>(
  connection: CoreConnection, endpoint: HttpEndpoint<I, O, P>, ids: NoInfer<P>, input: NoInfer<I>,
  failure: string, signal?: AbortSignal,
): Promise<O> {
  const response = await endpointFetch(connection, endpoint, ids, endpoint.body.parse(input), { signal });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    throw new Error(responseError(body, `${failure} (${response.status})`));
  }
  return endpoint.result.parse(await response.json());
}

/** Attention changes deliberately do not display any server response text. */
async function markSession(
  connection: CoreConnection, endpoint: typeof sessionHttp.viewed, id: string, failure: string,
): Promise<void> {
  const response = await endpointFetch(connection, endpoint, [id], undefined);
  if (!response.ok) throw new Error(`${failure} (${response.status})`);
}

/** Only HTTP success is required. Never retry a mutation or depend on reading its receipt. */
async function acknowledge<I, O, P extends string[]>(
  connection: CoreConnection, endpoint: HttpEndpoint<I, O, P>, ids: NoInfer<P>, input: NoInfer<I>,
  failure: string, { statusError, signal }: { statusError?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  const response = await endpointFetch(connection, endpoint, ids, input, { signal });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    if (statusError) throw new CoreHttpError(responseError(body, failure), response.status);
    throw new Error(responseError(body, `${failure} (${response.status})`));
  }
}

function responseError(body: unknown, fallback: string): string {
  if (typeof body !== "object" || body === null || !("error" in body)) return fallback;
  return typeof body.error === "string" ? body.error : fallback;
}

const pageFailure = "Could not access plugin page";

export async function readPluginPagePermission(connection: CoreConnection, plugin: string, id: string, signal?: AbortSignal) {
  return requestJson(connection, pageHttp.permission, [plugin, id], undefined, pageFailure, { signal });
}
export async function listPluginPageApprovals(connection: CoreConnection, signal?: AbortSignal) {
  return (await requestJson(connection, pageHttp.approvals, [], undefined, pageFailure, { signal })).approvals;
}
export async function revokePluginPageApproval(connection: CoreConnection, fingerprint: string) {
  pluginPagePermissionSchema.shape.fingerprint.parse(fingerprint);
  await acknowledge(connection, pageHttp.revoke, [fingerprint], undefined, pageFailure);
}
export async function openPluginPage(connection: CoreConnection, sessionId: string, plugin: string, id: string, input: PluginPageOpen) {
  return requestJson(connection, pageHttp.open, [sessionId, plugin, id], input, pageFailure);
}
export async function readPluginPageFile(connection: CoreConnection, sessionId: string, accessToken: string, signal?: AbortSignal) {
  return requestJson(connection, pageHttp.read, [sessionId], { accessToken }, pageFailure, { signal });
}
export async function writePluginPageFile(connection: CoreConnection, sessionId: string, accessToken: string, content: string, revision: string, signal?: AbortSignal) {
  return requestJson(connection, pageHttp.save, [sessionId], { accessToken, content, revision }, pageFailure, { signal });
}
/** Run tools for a page approved for `tools.call`, in order, in the chat it is open in. */
export async function callPluginPageTools(connection: CoreConnection, sessionId: string, accessToken: string, calls: readonly PluginPageToolCall[], signal?: AbortSignal) {
  const result = await requestJson(connection, pageHttp.tools, [sessionId], { accessToken, calls: [...calls] }, pageFailure, { signal });
  return result.results;
}
export async function closePluginPage(connection: CoreConnection, sessionId: string, accessToken: string) {
  await acknowledge(connection, pageHttp.close, [sessionId], pageHttp.close.body.parse({ accessToken }), pageFailure);
}

export { createPluginPageChannelConnection } from "./plugin-page-channel-client.js";
