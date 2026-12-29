import {
  ChatClient,
  ChatSession,
  createWebSocketTransportFactory,
  deleteSession,
  isRefreshRequired,
  markSessionTemporary,
  RefreshRequiredError,
  refreshRequired as requireRefresh,
} from "@promi/client";
import { PROMI_APP_CONTRACT_VERSION, type CoreConnection } from "@promi/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { api, errorMessage } from "../api.js";
import { coreConnectionKey, invalidateCoreState } from "../app-state-query.js";
import { isSurfaceChatId } from "../chat-organization.js";
import { serverAttachmentToFollow } from "../attachment-following.js";
import {
  abandonChatOpen,
  awaitFirstChatRender,
  beginChatOpen,
  markChatBootstrapPhase,
  markDisconnect,
  markChatOpenPhase,
  type ChatOpenProfile,
} from "../chat-open-profiler.js";
import { markMessageSocketFrame, markMessageSocketFrameHandled } from "../message-send-profiler.js";
import { RemoteSessionOpenCoordinator } from "../remote-session-opens.js";
import { NavigationIntentCoordinator } from "../session-loading.js";
import {
  isProtocolDisconnectNotice,
  reconnectDelay,
  sameCoreConnection,
  type AppPage,
  type HistoryMode,
  type NavigateToChat,
} from "./helpers.js";
import { createRemoteStateStore } from "./remote-state-store.js";
import { useProtocolSnapshot } from "./use-protocol-snapshot.js";
import { useRemoteSessionCache } from "./use-remote-session-cache.js";
import { useSessionTransitions } from "./use-session-transitions.js";

interface ChatRuntimeOptions {
  connection: CoreConnection | undefined;
  refreshRequired: boolean;
  workspaceDirectory: string | undefined;
  appPage: AppPage;
  routeIsLoading: boolean;
  navigateToChat: NavigateToChat;
  setNotice: Dispatch<SetStateAction<string | undefined>>;
}

export type ChatRuntime = ReturnType<typeof useChatRuntime>;

/**
 * The product client owns attachments and Chord owns live state replication; this hook owns the
 * protocol client, the attached chat view, and the guarded transitions between chats.
 */
export function useChatRuntime({
  connection,
  refreshRequired,
  workspaceDirectory,
  appPage,
  routeIsLoading,
  navigateToChat,
  setNotice,
}: ChatRuntimeOptions) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const clientRef = useRef<ChatClient | undefined>(undefined);
  const remoteRef = useRef<ChatSession | undefined>(undefined);
  const serverAttachmentFollowRef = useRef<{ attachmentId: string; sessionId: string } | undefined>(undefined);
  const remoteOpenCoordinatorRef = useRef<
    RemoteSessionOpenCoordinator<ChatClient, ChatSession> | undefined
  >(undefined);
  remoteOpenCoordinatorRef.current ??= new RemoteSessionOpenCoordinator(
    (client) => clientRef.current === client,
  );
  const [remoteStateStore] = useState(createRemoteStateStore);
  const [navigationIntents] = useState(() => new NavigationIntentCoordinator());
  const activeSessionIdRef = useRef<string | undefined>(undefined);
  const chatOpenProfileRef = useRef<ChatOpenProfile | undefined>(undefined);
  const manuallyUnreadSessionIdsRef = useRef(new Set<string>());
  const temporarySessionIdsRef = useRef(new Set<string>());
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | undefined>(undefined);
  const [connectedClient, setConnectedClient] = useState<ChatClient>();
  const protocolConnected = connectedClient !== undefined;
  const [activeSessionId, setActiveSessionId] = useState<string>();
  const [clientGeneration, setClientGeneration] = useState(0);
  const [protocolReconnecting, setProtocolReconnecting] = useState(false);
  const [openFailureId, setOpenFailureId] = useState<string>();
  const {
    sessionTransitionCoordinator,
    sessionTransition,
    beginSessionTransition,
    finishSessionTransition,
    supersedeSessionTransition,
    isCurrentSessionTransition,
  } = useSessionTransitions();
  const { protocolBusy, remoteDetached, hasAuthoritativeSnapshot } = useProtocolSnapshot(remoteStateStore);
  const {
    remoteCacheRef,
    remoteReleases,
    releaseRemote,
    cacheRemote,
    evictCachedRemote,
    trimRemoteCache,
  } = useRemoteSessionCache(remoteStateStore, activeSessionIdRef);

  const refreshProtocol = useCallback(() => {
    setOpenFailureId(undefined);
    setProtocolReconnecting(true);
    setClientGeneration((current) => current + 1);
  }, []);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  const retireRemoteOpen = useCallback(async (sessionId: string): Promise<void> => {
    await remoteOpenCoordinatorRef.current?.retire(sessionId);
  }, []);

  const attachSession = useCallback(
    async (sessionId: string) => {
      // Keep organization and sidebar selection, but release the previous live view.
      if (isSurfaceChatId(sessionId)) {
        if (activeSessionIdRef.current === sessionId) return true;
        supersedeSessionTransition();
        serverAttachmentFollowRef.current = undefined;
        activeSessionIdRef.current = sessionId;
        setActiveSessionId(sessionId);
        remoteRef.current = undefined;
        remoteStateStore.set(undefined);
        trimRemoteCache(undefined);
        return true;
      }
      const client = clientRef.current;
      if (!client) return false;
      setOpenFailureId(undefined);
      if (sessionId !== activeSessionIdRef.current) {
        manuallyUnreadSessionIdsRef.current.delete(sessionId);
      }
      const cached = remoteCacheRef.current.get(sessionId);
      const profile = beginChatOpen(sessionId, { cached: Boolean(cached) });
      chatOpenProfileRef.current = profile;
      if (cached?.remote.attached) {
        awaitFirstChatRender(profile);
        supersedeSessionTransition();
        activeSessionIdRef.current = sessionId;
        remoteRef.current = cached.remote;
        setActiveSessionId(sessionId);
        remoteStateStore.set(cached.state);
        trimRemoteCache(sessionId);
        return true;
      }

      const transition = beginSessionTransition({ kind: "open", sessionId });
      activeSessionIdRef.current = sessionId;
      setActiveSessionId(sessionId);
      remoteRef.current = undefined;
      remoteStateStore.set(undefined);

      try {
        if (cached) await evictCachedRemote(sessionId);
        await remoteReleases.current.get(sessionId);
        if (!isCurrentSessionTransition(transition)) {
          abandonChatOpen(profile);
          return false;
        }
        const openStartedAt = performance.now();
        const remote = await remoteOpenCoordinatorRef.current!.open(
          client,
          sessionId,
          () => ChatSession.open(client, sessionId, profile.id,
            (phase, durationMs) => markChatOpenPhase(profile, phase, durationMs)),
          (opened) => opened.dispose(),
          () => isCurrentSessionTransition(transition),
        );
        markChatOpenPhase(profile, "acquire-and-fold", performance.now() - openStartedAt);
        if (clientRef.current !== client) {
          await remote.dispose().catch(() => {});
          abandonChatOpen(profile);
          return false;
        }
        const snapshotStartedAt = performance.now();
        const entry = cacheRemote(remote);
        markChatOpenPhase(profile, "snapshot-read", performance.now() - snapshotStartedAt);
        if (!isCurrentSessionTransition(transition)) {
          abandonChatOpen(profile);
          trimRemoteCache(activeSessionIdRef.current);
          return false;
        }
        remoteRef.current = remote;
        remoteStateStore.set(entry.state);
        trimRemoteCache(sessionId);
        awaitFirstChatRender(profile);
        return true;
      } catch {
        abandonChatOpen(profile);
        if (clientRef.current === client && isCurrentSessionTransition(transition)) {
          activeSessionIdRef.current = undefined;
          setActiveSessionId(undefined);
          setOpenFailureId(sessionId);
        }
        return false;
      } finally {
        finishSessionTransition(transition);
      }
    },
    [
      beginSessionTransition,
      cacheRemote,
      evictCachedRemote,
      finishSessionTransition,
      isCurrentSessionTransition,
      remoteStateStore,
      supersedeSessionTransition,
      trimRemoteCache,
    ],
  );

  // A native extension move is already committed by the server. Hydrate THAT attachment, never
  // issue a second selection RPC. Explicit navigation, reconnect and later moves win.
  const followServerAttachment = useEffectEvent(async (client: ChatClient) => {
    if (isSurfaceChatId(router.state.location.search.chat) || isSurfaceChatId(client.attachment?.sessionId)) return;
    const attachment = serverAttachmentToFollow({
      attachment: client.attachment,
      currentClient: clientRef.current === client,
      selecting: client.selecting,
      sourceId: remoteRef.current?.id ?? serverAttachmentFollowRef.current?.sessionId,
      activeId: activeSessionIdRef.current,
      transitionPending: sessionTransitionCoordinator.current() !== undefined,
      routeLoading: routeIsLoading,
      automationsOpen: appPage === "automations",
      followingAttachmentId: serverAttachmentFollowRef.current?.attachmentId,
    });
    if (!attachment) return;
    const following = { attachmentId: attachment.attachmentId, sessionId: attachment.sessionId };
    serverAttachmentFollowRef.current = following;
    activeSessionIdRef.current = following.sessionId;
    setActiveSessionId(following.sessionId);
    remoteRef.current = undefined;
    remoteStateStore.set(undefined);
    let adopted: ChatSession | undefined;
    try {
      // Suppress route synchronization while the exact already-installed view hydrates.
      const hydration = client.adoptAttachment(following.attachmentId);
      // Observe a rejected hydration even if navigation itself fails first.
      void hydration.catch(() => {});
      await navigateToChat(following.sessionId);
      const intent = navigationIntents.current();
      const href = router.state.location.href;
      adopted = await hydration;
      if (clientRef.current !== client || client.selecting || !adopted.attached ||
        serverAttachmentFollowRef.current !== following || !navigationIntents.isCurrent(intent) ||
        router.state.location.href !== href || router.state.location.search.chat !== following.sessionId) {
        if (remoteRef.current !== adopted) await releaseRemote(adopted);
        return;
      }
      const entry = cacheRemote(adopted);
      remoteRef.current = adopted;
      activeSessionIdRef.current = adopted.id;
      setActiveSessionId(adopted.id);
      remoteStateStore.set(entry.state);
      trimRemoteCache(adopted.id);
    } catch {
      if (clientRef.current === client && serverAttachmentFollowRef.current === following &&
        client.attachment?.attachmentId === following.attachmentId) {
        setOpenFailureId(following.sessionId);
      }
    } finally {
      if (serverAttachmentFollowRef.current === following) serverAttachmentFollowRef.current = undefined;
    }
  });

  useEffect(() => {
    if (!connection || refreshRequired || isRefreshRequired()) return;
    let cancelled = false;
    let unsubscribeConnection: (() => void) | undefined;
    let unsubscribeAttachment: (() => void) | undefined;

    const queueReconnect = (): void => {
      if (cancelled || isRefreshRequired() || reconnectTimerRef.current !== undefined) return;
      setConnectedClient(undefined);
      setProtocolReconnecting(true);
      const delay = reconnectDelay(reconnectAttemptRef.current);
      reconnectAttemptRef.current += 1;
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = undefined;
        if (cancelled || isRefreshRequired()) return;
        void (async () => {
          try {
            const latest = await api().coreConnection();
            if (cancelled || isRefreshRequired()) return;
            if (sameCoreConnection(latest, connection)) {
              setClientGeneration((current) => current + 1);
            } else {
              queryClient.setQueryData(coreConnectionKey, latest);
            }
          } catch (error) {
            if (!(error instanceof RefreshRequiredError)) queueReconnect();
          }
        })();
      }, delay);
    };

    const client = new ChatClient({
      serverId: connection.serverId,
      onProtocolMismatch: () => {
        if (!cancelled) requireRefresh(PROMI_APP_CONTRACT_VERSION);
      },
      transport: import.meta.env.DEV
        ? createWebSocketTransportFactory(
            connection,
            WebSocket,
            markMessageSocketFrame,
            markMessageSocketFrameHandled,
          )
        : createWebSocketTransportFactory(connection),
    });
    unsubscribeAttachment = client.onAttachmentChange(() => {
      if (!cancelled) void followServerAttachment(client);
    });
    unsubscribeConnection = client.onConnectionStateChange((change) => {
      if (change.state === "disconnected") {
        markDisconnect("chat", change.reason);
        queueReconnect();
      }
    });

    void (async () => {
      try {
        const connectStartedAt = performance.now();
        await client.connect();
        markChatBootstrapPhase("protocol-connect", performance.now() - connectStartedAt);
        if (cancelled) {
          await client.dispose();
          return;
        }
        clientRef.current = client;
        setOpenFailureId(undefined);
        setConnectedClient(client);
        reconnectAttemptRef.current = 0;
        setProtocolReconnecting(false);
        setNotice((current) =>
          current && isProtocolDisconnectNotice(current) ? undefined : current,
        );
      } catch {
        if (!cancelled) queueReconnect();
      }
    })();

    return () => {
      cancelled = true;
      supersedeSessionTransition();
      if (reconnectTimerRef.current !== undefined) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = undefined;
      }
      setConnectedClient(undefined);
      unsubscribeConnection?.();
      unsubscribeAttachment?.();
      serverAttachmentFollowRef.current = undefined;
      for (const entry of remoteCacheRef.current.values()) {
        entry.unsubscribe();
        void releaseRemote(entry.remote, true);
      }
      remoteCacheRef.current.clear();
      remoteOpenCoordinatorRef.current?.clear();
      void client.dispose();
      if (clientRef.current === client) clientRef.current = undefined;
      remoteRef.current = undefined;
    };
  }, [
    clientGeneration,
    connection,
    refreshRequired,
    queryClient,
    releaseRemote,
    supersedeSessionTransition,
  ]);

  const createChat = useCallback(
    async (
      historyMode: HistoryMode = "push",
      temporary = false,
    ) => {
      const client = clientRef.current;
      if (!client || !workspaceDirectory || (temporary && !connection)) return false;
      const intent = navigationIntents.begin();
      const transition = beginSessionTransition({ kind: "create" });
      try {
        if (!isCurrentSessionTransition(transition)) return false;
        const remote = await ChatSession.create(client, {
          cwd: workspaceDirectory,
          ...(temporary ? { name: "Temporary chat" } : {}),
        });
        const remoteId = remote.id;
        if (!remoteId) {
          await remote.dispose().catch(() => {});
          throw new Error("The new conversation has no ID");
        }
        if (temporary && connection) {
          temporarySessionIdsRef.current.add(remoteId);
          try {
            await markSessionTemporary(connection, remoteId);
          } catch (error) {
            await remote.dispose().catch(() => {});
            try {
              await deleteSession(connection, remoteId);
              temporarySessionIdsRef.current.delete(remoteId);
              await invalidateCoreState(queryClient, connection, "chats");
            } catch {
              // Keep a failed temporary creation hidden for this renderer session.
            }
            throw error;
          }
        }
        const entry = cacheRemote(remote);
        if (!isCurrentSessionTransition(transition)) {
          // A background re-attach (route sync, reconnect) may have superseded the transition while
          // the chat was being made. Unless the person navigated somewhere since clicking, still go
          // to the chat they asked for; the route then attaches it.
          if (navigationIntents.isCurrent(intent)) void navigateToChat(remoteId, historyMode);
          else trimRemoteCache(activeSessionIdRef.current);
          return navigationIntents.isCurrent(intent);
        }
        activeSessionIdRef.current = remote.id;
        remoteRef.current = remote;
        setActiveSessionId(remote.id);
        remoteStateStore.set(entry.state);
        void navigateToChat(remote.id, historyMode);
        trimRemoteCache(remote.id);
        return true;
      } catch (cause) {
        if (isCurrentSessionTransition(transition)) {
          setNotice(errorMessage(cause));
        }
        return false;
      } finally {
        finishSessionTransition(transition);
      }
    },
    [
      workspaceDirectory,
      beginSessionTransition,
      cacheRemote,
      connection,
      finishSessionTransition,
      isCurrentSessionTransition,
      navigationIntents,
      navigateToChat,
      queryClient,
      remoteStateStore,
      trimRemoteCache,
    ],
  );

  return {
    clientRef,
    remoteRef,
    serverAttachmentFollowRef,
    activeSessionIdRef,
    chatOpenProfileRef,
    manuallyUnreadSessionIdsRef,
    temporarySessionIdsRef,
    remoteStateStore,
    navigationIntents,
    sessionTransitionCoordinator,
    sessionTransition,
    supersedeSessionTransition,
    connectedClient,
    protocolConnected,
    protocolReconnecting,
    activeSessionId,
    setActiveSessionId,
    openFailureId,
    setOpenFailureId,
    protocolBusy,
    remoteDetached,
    hasAuthoritativeSnapshot,
    refreshProtocol,
    attachSession,
    retireRemoteOpen,
    evictCachedRemote,
    createChat,
  };
}
