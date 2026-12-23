import type { ChatRenderMode } from "./chat-render-mode.js";
import { createDevicePreference } from "./device-preference.js";

export const CHAT_DISPLAY_DEFAULT_STORAGE_KEY = "promi-chat-display-default";

export function parseChatDisplayDefault(stored: string | null): ChatRenderMode {
  return stored === "simple" ? "simple" : "default";
}

/** How ordinary chats render on this device when they have no `/display` choice of their own. */
export const chatDisplayDefault = createDevicePreference<ChatRenderMode>(
  CHAT_DISPLAY_DEFAULT_STORAGE_KEY,
  parseChatDisplayDefault,
);
