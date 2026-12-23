import { coreStateEnvelopeSchema } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AskPromiButton } from "./AskPromiButton.js";

function renderEntry({ working = false, waiting = false, unread = false, disabled = false, count = 0, active = true } = {}) {
  const client = new QueryClient();
  client.setQueryData(["core", "pending", "state", "chats"], coreStateEnvelopeSchema.parse({
    section: "chats", revision: 1, state: {
      workingSessionIds: working ? ["main"] : [],
      chats: [{ id: "main", title: "Main Chat", kind: "profile", tags: [], archived: false,
        trustedDirectories: [], createdAt: 1, updatedAt: 1, lastMessageAt: 1,
        messageCount: 1, needsAttention: unread || count > 0, ...(count > 0 ? { unreadCount: count, firstUnreadAt: 1 } : {}) }],
    },
  }));
  client.setQueryData(["core", "pending", "state", "activity"], coreStateEnvelopeSchema.parse({
    section: "activity", revision: 1, state: {
      interactions: waiting ? [{ id: "00000000-0000-4000-8000-000000000001",
        kind: "confirm", sessionId: "main", title: "Approve change?", message: "Review it first." }] : [],
    },
  }));
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(AskPromiButton, { sessionId: "main", active, disabled, onOpen: () => {}, onMarkUnread: () => {} })));
}

describe("AskPromiButton", () => {
  it("places the label before a still idle mascot, with no extra status icon", () => {
    const html = renderEntry();
    expect(html).toContain('src="/assets/promi/promi-idle.png"');
    expect(html.indexOf(">Promi<")).toBeLessThan(html.indexOf("<picture"));
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('data-status="idle"');
    expect(html).not.toContain("ask-promi-status");
    expect(html).not.toContain("assets/logo.png");
    expect(html).not.toContain("Plan, organize");
  });
  it.each([
    { working: true, waiting: false, unread: true, status: "working", mode: "reviewing" },
    { working: true, waiting: true, unread: false, status: "attention", mode: "waiting" },
    { working: false, waiting: false, unread: true, status: "attention", mode: "idle" },
  ])("uses live $status state without animating unread-but-idle chats", ({ status, mode, ...state }) => {
    const html = renderEntry(state);
    expect(html).toContain(`data-status="${status}"`);
    expect(html).toContain(`data-mode="${mode}"`);
    expect(html).toContain(status === "attention" ? "Promi · Needs attention" : "Promi · Working");
  });
  it.each([
    { count: 3, badge: ">3<", label: "Promi · 3 unread replies" },
    { count: 1, badge: ">1<", label: "Promi · 1 unread reply" },
    { count: 12, badge: ">9+<", label: "Promi · 12 unread replies" },
  ])("counts $count unread replies with a badge the label also reads out", ({ count, badge, label }) => {
    const html = renderEntry({ count, active: false });
    expect(html).toContain('data-status="attention"');
    expect(html).toContain(`data-testid="ask-promi-unread" aria-hidden="true"${badge}/span>`);
    expect(html).toContain(`aria-label="${label}"`);
  });
  it("adds the unread count to a live working status", () => {
    const html = renderEntry({ count: 2, working: true, active: false });
    expect(html).toContain('data-status="working"');
    expect(html).toContain('aria-label="Promi · Working · 2 unread replies"');
  });
  it("shows a dot, not a number, for an unread mark without new replies", () => {
    const html = renderEntry({ unread: true, active: false });
    expect(html).toContain('data-kind="dot"');
    expect(html).toContain('aria-label="Promi · Needs attention"');
    expect(renderEntry({ active: false })).not.toContain("ask-promi-unread");
  });
  it("hides the count while Ask Promi is open", () => {
    const html = renderEntry({ count: 2 });
    expect(html).not.toContain("ask-promi-unread");
    expect(html).toContain('aria-label="Promi · Needs attention"');
  });
  it("keeps unavailable entries disabled and still", () => {
    const html = renderEntry({ working: true, disabled: true });
    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-label="Promi · Unavailable"');
    expect(html).toContain('src="/assets/promi/promi-idle.png"');
  });
});
