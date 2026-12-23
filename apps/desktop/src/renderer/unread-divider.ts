import type { ChatMetadata } from "@promi/protocol";
import { useState } from "react";

/** Where unread replies began when the chat was opened. */
export type UnreadDivider = { count: number; firstUnreadAt: number };

export type UnreadCapture = { chatId: string | undefined; divider: UnreadDivider | undefined };

type UnreadChat = Pick<ChatMetadata, "id" | "unreadCount" | "firstUnreadAt">;

/**
 * The capture for the chat now displayed. It is taken once, the first time the
 * chat's metadata is known, and kept until a different chat opens.
 */
export function nextUnreadCapture(
  capture: UnreadCapture,
  chatId: string | undefined,
  chat: UnreadChat | undefined,
  eligible: boolean,
): UnreadCapture {
  if (capture.chatId === chatId) return capture;
  if (chatId !== undefined && chat?.id !== chatId) return capture;
  return {
    chatId,
    divider: eligible && chat?.unreadCount && chat.firstUnreadAt !== undefined
      ? { count: chat.unreadCount, firstUnreadAt: chat.firstUnreadAt }
      : undefined,
  };
}

/**
 * Opening a chat sends a view receipt that clears its count, so the divider
 * keeps what was unread on arrival.
 */
export function useUnreadDividerOnOpen(
  chatId: string | undefined,
  chat: UnreadChat | undefined,
  eligible: boolean,
): UnreadDivider | undefined {
  const [capture, setCapture] = useState<UnreadCapture>({ chatId: undefined, divider: undefined });
  const next = nextUnreadCapture(capture, chatId, chat, eligible);
  if (next !== capture) setCapture(next);
  return next.chatId === chatId ? next.divider : undefined;
}
