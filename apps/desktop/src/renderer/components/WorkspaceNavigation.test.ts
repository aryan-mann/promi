import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MobileCanvasButton, MobileChatsButton, WorkspaceNavigationProvider } from "./WorkspaceNavigation.js";

function navigation(canvasAvailable: boolean) {
  return renderToStaticMarkup(createElement(WorkspaceNavigationProvider, {
    canvasAvailable, toggleChats: () => {}, chatsCollapsed: false, onOpenConversation: () => {},
    children: [createElement(MobileChatsButton, { key: "chats" }), createElement(MobileCanvasButton, { key: "canvas" })],
  }));
}

describe("mobile top bar destinations", () => {
  it("starts on the conversation with chats and canvas closed", () => {
    const html = navigation(true);
    expect(html).toContain('data-semantic-id="mobile-chats-toggle"');
    expect(html).toContain('data-semantic-id="mobile-canvas-toggle"');
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(2);
  });

  it("does not offer an empty canvas before a conversation is available", () => {
    const html = navigation(false);
    expect(html).not.toContain("mobile-canvas-toggle");
  });
});
