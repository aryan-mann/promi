/**
 * One conversation can be drawn several ways. The transcript data never changes; a render mode only
 * decides how an assistant turn is presented.
 */
export type ChatRenderMode = "default" | "simple";

export interface ChatView {
  readonly renderMode: ChatRenderMode;
}

/**
 * Every chat, Ask Promi included, uses this device's default display mode unless its own
 * `/display` choice overrides it.
 */
export function resolveChatView({
  deviceDisplayMode = "default",
  displayMode,
}: {
  deviceDisplayMode?: ChatRenderMode;
  displayMode?: ChatRenderMode;
}): ChatView {
  return { renderMode: displayMode ?? deviceDisplayMode };
}
