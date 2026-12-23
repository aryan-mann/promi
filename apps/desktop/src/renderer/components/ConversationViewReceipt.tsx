import { markSessionViewed } from "@promi/client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { errorMessage } from "../api.js";
import { coreStateKey, useCoreConnection } from "../app-state-query.js";
import { useMobileLayout } from "../use-mobile-layout.js";
import { useOptionalWorkspaceNavigation } from "./WorkspaceNavigation.js";

/** Hidden mobile surfaces must not clear unread completions. */
export function ConversationViewReceipt({ chatId, enabled, onError }: {
  chatId: string | undefined;
  enabled: boolean;
  onError(chatId: string, message: string): void;
}) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const mobile = useMobileLayout();
  const surface = useOptionalWorkspaceNavigation()?.surface;
  const visible = !mobile || surface === undefined || surface === "conversation";
  useEffect(() => {
    if (!connection || !chatId || !enabled || !visible) return;
    let marking = false;
    const markVisibleChatViewed = () => {
      if (document.visibilityState !== "visible" || marking) return;
      marking = true;
      void markSessionViewed(connection, chatId)
        .then(
          // Read the acknowledged state straight away instead of waiting for the push notice.
          () => queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "chats"), exact: true }),
          (cause: unknown) => onError(chatId, errorMessage(cause)),
        )
        .finally(() => { marking = false; });
    };
    markVisibleChatViewed();
    document.addEventListener("visibilitychange", markVisibleChatViewed);
    return () => document.removeEventListener("visibilitychange", markVisibleChatViewed);
  }, [chatId, connection, enabled, onError, queryClient, visible]);
  return null;
}
