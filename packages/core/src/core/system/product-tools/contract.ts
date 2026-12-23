import type { ChatMetadata, ModelRef, ThinkingLevel } from "@promi/protocol";

/** Engine-independent DTOs shared with native product tools; do not import the legacy
 * meta-chats/notify extension modules to obtain these types. */
export interface ChatOrganizationChanges {
  title?: string; emoji?: string; description?: string; archived?: boolean;
  projectId?: string | null; snoozedTill?: number | null;
}
export interface ChatCreationRequest {
  title: string; initialUserMessage: string; autostart: boolean;
  projectId?: string; parentChatId?: string; model?: ModelRef; thinkingLevel?: ThinkingLevel;
}
export interface ChatCreationResult {
  chat: ChatMetadata; workStatus: "primed" | "started"; projectId?: string; threadName?: string;
  model?: string; thinkingLevel?: ThinkingLevel;
}
export type NotificationEvent = "progress" | "completion" | "blocker" | "info";
export type NotificationRequest = { title: string; content: string; summary?: string; urgent?: boolean } & (
  { kind: "chat"; chatId: string } | { kind: "project"; event: NotificationEvent } | { kind: "parent"; event: NotificationEvent });
export type ProjectNotificationDetails = { id: string; name: string; threadName: string; event: NotificationEvent; eventId: string };
export type ParentNotificationDetails = { event: NotificationEvent; eventId: string };
export interface NotificationDelivery { chatId: string; status: "inserted" | "queued" | "deduplicated"; notificationId?: string }
