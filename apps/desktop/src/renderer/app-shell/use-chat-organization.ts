import { deleteSession, markSessionUnread, updateChat as updateChatRequest } from "@promi/client";
import type { ChatMetadata, ChatUpdate, CoreConnection } from "@promi/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, type Dispatch, type SetStateAction } from "react";

import { errorMessage } from "../api.js";
import { invalidateCoreState } from "../app-state-query.js";
import { fallbackChats } from "../chat-organization.js";
import { nestedDescendantIds } from "../project-navigation.js";
import type { NavigateToChat } from "./helpers.js";
import type { ChatRuntime } from "./use-chat-runtime.js";

interface ChatOrganizationOptions {
  connection: CoreConnection | undefined;
  allChats: readonly ChatMetadata[] | undefined;
  runtime: ChatRuntime;
  navigateToChat: NavigateToChat;
  showSessionNotice(sessionId: string, message: string): void;
  setNotice: Dispatch<SetStateAction<string | undefined>>;
}

/** The listed chats and the rename, pin, unread, archive, and delete requests on them. */
export function useChatOrganization({
  connection,
  allChats,
  runtime,
  navigateToChat,
  showSessionNotice,
  setNotice,
}: ChatOrganizationOptions) {
  const queryClient = useQueryClient();
  const {
    activeSessionIdRef,
    createChat,
    evictCachedRemote,
    manuallyUnreadSessionIdsRef,
    navigationIntents,
    remoteRef,
    remoteStateStore,
    retireRemoteOpen,
    setActiveSessionId,
    supersedeSessionTransition,
    temporarySessionIdsRef,
  } = runtime;

  const refreshChats = useCallback(async () => {
    if (connection) await invalidateCoreState(queryClient, connection, "chats");
  }, [connection, queryClient]);

  const deleteChatMutation = useMutation({
    mutationFn: async (sessionId: string) => {
      if (!connection) throw new Error("Promi is not connected");
      await deleteSession(connection, sessionId);
    },
    onSuccess: refreshChats,
  });
  const markUnreadMutation = useMutation({
    mutationFn: async (sessionId: string) => {
      if (!connection) throw new Error("Promi is not connected");
      await markSessionUnread(connection, sessionId);
    },
    onSuccess: refreshChats,
  });
  const updateChatMutation = useMutation({
    mutationFn: async ({ sessionId, update }: { sessionId: string; update: ChatUpdate }) => {
      if (!connection) throw new Error("Promi is not connected");
      await updateChatRequest(connection, sessionId, update);
    },
    onSuccess: refreshChats,
  });

  const chatRecords = useMemo(
    () => allChats?.filter(
      (chat) => chat.kind === "chat" && !temporarySessionIdsRef.current.has(chat.id),
    ) ?? [],
    [allChats],
  );
  // Never select a linked process implicitly on Home, archive, or delete.
  const listedSessions = useMemo(() => fallbackChats(chatRecords).filter(chat => !chat.surface), [chatRecords]);
  const updateChatMetadata = useCallback(
    async (sessionId: string, update: ChatUpdate) => {
      try {
        await updateChatMutation.mutateAsync({ sessionId, update });
        return true;
      } catch (cause) {
        showSessionNotice(sessionId, errorMessage(cause));
        return false;
      }
    },
    [showSessionNotice, updateChatMutation.mutateAsync],
  );
  const markChatUnread = useCallback(async (sessionId: string) => {
    manuallyUnreadSessionIdsRef.current.add(sessionId);
    try {
      await markUnreadMutation.mutateAsync(sessionId);
    } catch (cause) {
      manuallyUnreadSessionIdsRef.current.delete(sessionId);
      showSessionNotice(sessionId, errorMessage(cause));
    }
  }, [markUnreadMutation.mutateAsync, showSessionNotice]);
  const archiveChat = useCallback(
    async (sessionId: string) => {
      const navigationIntent = navigationIntents.current();
      if (!(await updateChatMetadata(sessionId, { archived: true }))) return;
      if (
        activeSessionIdRef.current !== sessionId ||
        !navigationIntents.isCurrent(navigationIntent)
      ) return;
      // Archiving a chat also archives its sub-threads and forks; don't land on one of them.
      const leaving = nestedDescendantIds(chatRecords, sessionId);
      const target = listedSessions.find((session) => session.id !== sessionId && !leaving.has(session.id));
      if (target) await navigateToChat(target.id);
      else await createChat();
    },
    [chatRecords, createChat, listedSessions, navigationIntents, navigateToChat, updateChatMetadata],
  );
  const removeChat = useCallback(
    async (sessionId: string) => {
      const deletingActive = sessionId === activeSessionIdRef.current;
      const deletionIntent = deletingActive ? navigationIntents.begin() : undefined;
      const retiredOpen = retireRemoteOpen(sessionId);
      if (deletingActive) {
        supersedeSessionTransition();
        remoteRef.current = undefined;
        activeSessionIdRef.current = undefined;
        remoteStateStore.set(undefined);
        setActiveSessionId(undefined);
      }
      await retiredOpen;
      await evictCachedRemote(sessionId);

      try {
        await deleteChatMutation.mutateAsync(sessionId);
      } catch (cause) {
        setNotice(errorMessage(cause));
        if (
          deletionIntent !== undefined &&
          activeSessionIdRef.current === undefined &&
          navigationIntents.isCurrent(deletionIntent)
        ) {
          await navigateToChat(sessionId, "replace");
        }
        return;
      }

      if (
        deletionIntent === undefined ||
        activeSessionIdRef.current !== undefined ||
        !navigationIntents.isCurrent(deletionIntent)
      ) return;
      const target = listedSessions.find((session) => session.id !== sessionId);
      if (target) await navigateToChat(target.id, "replace");
      else await createChat("replace");
    },
    [
      createChat,
      deleteChatMutation.mutateAsync,
      evictCachedRemote,
      listedSessions,
      navigationIntents,
      navigateToChat,
      remoteStateStore,
      retireRemoteOpen,
      supersedeSessionTransition,
    ],
  );
  const renameChat = useCallback((sessionId: string, title: string) => {
    void updateChatMetadata(sessionId, { title });
  }, [updateChatMetadata]);
  const setChatPinned = useCallback((sessionId: string, pinned: boolean) => {
    void updateChatMetadata(sessionId, { pinned });
  }, [updateChatMetadata]);
  const archiveListedChat = useCallback((sessionId: string) => {
    void archiveChat(sessionId);
  }, [archiveChat]);
  const restoreChat = useCallback((sessionId: string) => {
    void updateChatMetadata(sessionId, { archived: false });
  }, [updateChatMetadata]);
  const deleteListedChat = useCallback((sessionId: string) => {
    void removeChat(sessionId);
  }, [removeChat]);

  return {
    chatRecords,
    listedSessions,
    markChatUnread,
    updateChatMetadata,
    renameChat,
    setChatPinned,
    archiveListedChat,
    restoreChat,
    deleteListedChat,
  };
}
