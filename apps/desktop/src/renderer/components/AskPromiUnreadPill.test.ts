import { coreStateEnvelopeSchema } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AskPromiUnreadPill } from "./AskPromiUnreadPill.js";

function renderPill(chat: { unreadCount?: number; needsAttention: boolean }) {
  const client = new QueryClient();
  client.setQueryData(["core", "pending", "state", "chats"], coreStateEnvelopeSchema.parse({
    section: "chats", revision: 1, state: {
      workingSessionIds: [],
      chats: [{ id: "main", title: "Main Chat", kind: "profile", tags: [], archived: false,
        trustedDirectories: [], createdAt: 1, updatedAt: 1, lastMessageAt: 1, messageCount: 1,
        ...(chat.unreadCount ? { firstUnreadAt: 1 } : {}), ...chat }],
    },
  }));
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(AskPromiUnreadPill, { sessionId: "main", onOpen: () => {} })));
}

describe("AskPromiUnreadPill", () => {
  it("shows Promi and its unread count, capped, with the full name for screen readers", () => {
    const html = renderPill({ unreadCount: 2, needsAttention: true });
    expect(html).toContain('aria-label="Open Promi · 2 unread replies"');
    expect(html).toContain('class="ask-promi-unread-pill-name">Promi<');
    expect(html).toContain('class="ask-promi-unread-pill-count">2<');
    expect(renderPill({ unreadCount: 14, needsAttention: true })).toContain('class="ask-promi-unread-pill-count">9+<');
  });
  it("stays away without unread replies, including a plain unread mark", () => {
    expect(renderPill({ needsAttention: false })).toBe("");
    expect(renderPill({ needsAttention: true })).toBe("");
  });
});
