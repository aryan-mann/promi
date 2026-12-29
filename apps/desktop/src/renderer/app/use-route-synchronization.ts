import { AppRoute } from "../../../scripts/app-routes.mjs";
import type { Project } from "@promi/protocol";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { isSurfaceChatId } from "../chat-organization.js";
import type { AppPage, NavigateToChat } from "./helpers.js";
import type { ChatRuntime } from "./use-chat-runtime.js";

interface RouteSynchronizationOptions {
  runtime: ChatRuntime;
  appPage: AppPage;
  bootstrapChatsReady: boolean;
  routeChatId: string | undefined;
  routeHref: string;
  routeIsLoading: boolean;
  profileSessionId: string | undefined;
  requestedProject: Project | undefined;
  listedSessions: readonly { readonly id: string }[];
  navigateToChat: NavigateToChat;
}

/** The URL owns selection; this keeps the attached chat in step with it. */
export function useRouteSynchronization({
  runtime,
  appPage,
  bootstrapChatsReady,
  routeChatId,
  routeHref,
  routeIsLoading,
  profileSessionId,
  requestedProject,
  listedSessions,
  navigateToChat,
}: RouteSynchronizationOptions): void {
  const router = useRouter();
  const {
    attachSession,
    clientRef,
    connectedClient,
    navigationIntents,
    openFailureId,
    protocolConnected,
    remoteDetached,
    remoteRef,
    serverAttachmentFollowRef,
    sessionTransitionCoordinator,
    setOpenFailureId,
    supersedeSessionTransition,
  } = runtime;

  // Electron: clicking a desktop notification from a chat opens that chat.
  useEffect(() => {
    const open = (event: Event) => {
      const chat = event instanceof CustomEvent && typeof event.detail === "string" ? event.detail : undefined;
      if (chat) void navigateToChat(chat);
    };
    window.addEventListener("promi:open-chat", open);
    return () => window.removeEventListener("promi:open-chat", open);
  }, [navigateToChat]);

  useEffect(() => router.subscribe("onBeforeNavigate", ({ hrefChanged }) => {
    if (!hrefChanged) return;
    setOpenFailureId(undefined);
    navigationIntents.begin();
    supersedeSessionTransition();
  }), [navigationIntents, router, supersedeSessionTransition]);

  // The URL owns selection; an attachment is only the asynchronous live view of that selection.
  // Reading current runtime state here avoids re-opening chats on unrelated metadata updates.
  const synchronizeRoute = useEffectEvent(() => {
    // A direct chat ID needs no secondary settings/model/automation hydration. Core attachment
    // remains authoritative for identity, access and interactivity; root/project resolution still
    // waits for the metadata that names its target.
    if (routeIsLoading || (!routeChatId && !bootstrapChatsReady)) return;
    if (appPage === "onboard") {
      if (!profileSessionId) return;
      void router.navigate({
        to: AppRoute.Chat,
        search: (current) => ({ ...current, chat: profileSessionId }),
        replace: true,
      });
      return;
    }
    if (appPage === "automations" || appPage === "settings") return;
    if (appPage === "project" && !requestedProject) return;
    const target = routeChatId;
    if (target && isSurfaceChatId(target)) {
      void attachSession(target);
      return;
    }
    if (!protocolConnected || !clientRef.current) return;
    const following = serverAttachmentFollowRef.current;
    if (following && following.sessionId === target &&
      clientRef.current.attachment?.attachmentId === following.attachmentId) return;
    if (!target) {
      // A fresh profile has no ordinary chats yet, so it opens straight into Ask Promi.
      const latest = listedSessions[0]?.id ?? profileSessionId;
      if (latest) void navigateToChat(latest, "replace");
      return;
    }
    if (remoteRef.current?.id === target && remoteRef.current.attached) return;
    const pending = sessionTransitionCoordinator.current();
    if (pending?.kind === "open" && pending.sessionId === target) return;
    if (openFailureId === target) return;
    void attachSession(target);
  });
  useEffect(() => {
    synchronizeRoute();
  }, [appPage, bootstrapChatsReady,
    profileSessionId, connectedClient, routeChatId, requestedProject, routeHref, routeIsLoading, openFailureId]);

  // Runtime replacement retires the live view without changing the URL or client.
  // Reacquire through the same guarded route selection path; never retry a mutation.
  // Only a real detached snapshot triggers this: clearing state during navigation or
  // deletion must not reopen the conversation that is being left.
  useEffect(() => {
    if (remoteDetached) synchronizeRoute();
  }, [remoteDetached]);
}
