import { AppRoute } from "../../../scripts/app-routes.mjs";
import type { ChatMetadata, CoreStateEnvelope } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { chatStateOptions, useCoreConnection } from "../app-state-query.js";
import {
  completionNotificationBody,
  completionTimes,
  newlyCompletedChats,
  type CompletionTimes,
} from "../completion-notifications.js";
import { completionNotificationsEnabled, isWebAppEnvironment } from "../pwa.js";

const selectChats = (
  envelope: Extract<CoreStateEnvelope, { section: "chats" }>,
): readonly ChatMetadata[] => envelope.state.chats;

/** Turns authoritative completion edges into device notifications while the web app is backgrounded. */
export function CompletionNotifications() {
  const router = useRouter();
  const connection = useCoreConnection();
  const { data: chats } = useQuery({
    ...chatStateOptions(connection),
    select: selectChats,
  });
  const previousRef = useRef<CompletionTimes | undefined>(undefined);

  useEffect(() => {
    if (!chats) return;
    const previous = previousRef.current;
    previousRef.current = completionTimes(chats);
    if (!previous) return;
    if (!canNotify()) return;

    for (const chat of newlyCompletedChats(previous, chats)) {
      const href = router.buildLocation({ to: AppRoute.Chat, search: { chat: chat.id } }).href;
      void showCompletionNotification(chat, new URL(href, location.href).href).catch((error: unknown) => {
        console.warn("Promi completion notification failed", error);
      });
    }
  }, [chats, router]);

  return null;
}

function canNotify(): boolean {
  return (
    isWebAppEnvironment() &&
    document.visibilityState !== "visible" &&
    completionNotificationsEnabled() &&
    "Notification" in window &&
    Notification.permission === "granted" &&
    "serviceWorker" in navigator
  );
}

async function showCompletionNotification(chat: ChatMetadata, url: string): Promise<void> {
  const registration = await navigator.serviceWorker.ready;
  await registration.showNotification(`${chat.title} is ready`, {
    body: completionNotificationBody(chat),
    icon: new URL("/__promi/pwa/icons/pwa-192.png", location.origin).href,
    badge: new URL("/__promi/pwa/icons/pwa-192.png", location.origin).href,
    tag: `promi-chat-${chat.id}`,
    data: { url },
  });
}
