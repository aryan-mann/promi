// @vitest-environment happy-dom
import type { NotificationTranscriptItem } from "@promi/protocol";
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The message links back to its source chat; outside a router, stub navigation.
vi.mock("@tanstack/react-router", () => ({
  Link: ({ search, to, ...props }: ComponentProps<"a"> & { to: string; search: { chat: string } }) =>
    createElement("a", { ...props, href: `${to}?chat=${encodeURIComponent(search.chat)}` }),
}));

import { rememberNotificationCollapsed } from "../notification-collapse.js";
import { NotificationMessage } from "./NotificationMessage.js";

const legacyNotification = {
  id: "notification-legacy",
  role: "notification",
  source: {
    chatId: "automation-chat",
    title: "Daily Slack and GitHub digest · Sep 17, 2026, 7:48 PM",
    automation: {
      id: "daily-digest",
      name: "Daily Slack and GitHub digest",
    },
  },
  title: "North daily digest",
  priority: "high",
  content: "Digest content",
  timestamp: Date.UTC(2026, 8, 17, 12, 52),
} satisfies NotificationTranscriptItem;

const projectNotification = {
  ...legacyNotification,
  id: "notification-project",
  source: { chatId: "thread-chat", title: "Build navigation" },
  title: "Navigation implementation complete",
  priority: "normal",
  urgent: false,
  notificationId: "00000000-0000-4000-8000-000000000001",
  summary: "All navigation tests pass.",
  content: "Internal agent instructions",
  project: {
    id: "project-1",
    name: "Website",
    threadName: "build-navigation",
    event: "completion",
    eventId: "a".repeat(64),
  },
} satisfies NotificationTranscriptItem;

beforeEach(() => {
  vi.stubGlobal("localStorage", createMemoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("NotificationMessage", () => {
  it("shows legacy notifications as a collapsed row with a concise source", () => {
    const markup = renderToStaticMarkup(createElement(NotificationMessage, { notification: legacyNotification }));

    expect(markup).toContain("North daily digest</span>");
    expect(markup).toContain(">Daily Slack and GitHub digest</span>");
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain("Digest content");
  });

  it("renders a new project event as a compact collapsed status row", () => {
    const markup = renderToStaticMarkup(createElement(NotificationMessage, {
      notification: projectNotification,
    }));

    expect(markup).toContain("notification-message-row");
    expect(markup).toContain("Completed: ");
    expect(markup).toContain(">Build navigation</span>");
    expect(markup).toContain("Navigation implementation complete");
    expect(markup).toContain('data-notification-event="completion"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain("All navigation tests pass.");
  });

  it("distinguishes a worker handoff from accepted completion", () => {
    const markup = renderToStaticMarkup(createElement(NotificationMessage, {
      notification: { ...projectNotification, project: { ...projectNotification.project, event: "ready" } },
    }));
    expect(markup).toContain("Ready for review: ");
    expect(markup).not.toContain("Completed: ");
  });

  it("distinguishes an urgent attributed model message", () => {
    const markup = renderToStaticMarkup(createElement(NotificationMessage, {
      notification: { ...projectNotification, urgent: true },
    }));

    expect(markup).toContain("data-semantic-id=\"chat-model-message\"");
    expect(markup).toContain('data-tone="attention"');
    expect(markup).toContain("Urgent: ");
  });

  it("persists explicit expanded state for notifications that default collapsed", () => {
    rememberNotificationCollapsed(projectNotification.id, false);

    const markup = renderToStaticMarkup(createElement(NotificationMessage, {
      notification: projectNotification,
    }));

    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain("All navigation tests pass.");
    expect(markup).not.toContain("Internal agent instructions");
    expect(markup).toContain("Open Build navigation");
  });

  it("never falls back to legacy content in a remembered expanded row", () => {
    rememberNotificationCollapsed(legacyNotification.id, false);
    const markup = renderToStaticMarkup(createElement(NotificationMessage, { notification: legacyNotification }));
    expect(markup).toContain("Open Daily Slack and GitHub digest");
    expect(markup).not.toContain("Digest content");
  });

  it("keeps scheduler instructions hidden even when a previous preference was expanded", () => {
    rememberNotificationCollapsed(legacyNotification.id, false);
    const markup = renderToStaticMarkup(createElement(NotificationMessage, { notification: {
      ...legacyNotification, notificationKind: "scheduled-return", title: "Check the build result",
      content: "Scheduler instructions and untrusted check output", summary: "Unexpected scheduler detail",
    } }));

    expect(markup).toContain("Check the build result");
    expect(markup).not.toContain("untrusted check output");
    expect(markup).not.toContain("Unexpected scheduler detail");
    expect(markup).not.toContain("aria-expanded");
  });

  it("keeps same-chat system notes, scheduled returns, and automation starts free of backlinks", () => {
    for (const notificationKind of [undefined, "scheduled-return", "automation-start"] as const) {
      const row = renderToStaticMarkup(createElement(NotificationMessage, {
        currentChatId: notificationKind ? "another-chat" : projectNotification.source.chatId,
        notification: { ...projectNotification, notificationKind, project: undefined },
      }));
      expect(row).not.toContain('class="notification-message-source"');
      expect(row).not.toContain('href=');
      expect(row).toContain(notificationKind === "scheduled-return" ? "lucide-clock-3" : notificationKind === "automation-start" ? "lucide-play" : "lucide-info");
    }
  });

  it("gives ordinary updates and typed handoffs different quiet icons and the same backlink", () => {
    for (const notificationKind of [undefined, "handoff"] as const) {
      const row = renderToStaticMarkup(createElement(NotificationMessage, {
        currentChatId: "receiving-chat",
        notification: { ...projectNotification, project: undefined, notificationKind },
      }));
      expect(row).toContain(notificationKind ? "lucide-corner-down-right" : "lucide-message-square");
      expect(row).toContain('href="/?chat=thread-chat"');
      expect(row).toContain('aria-label="Open source chat: Build navigation"');
    }
  });

  it("expands a handoff to show the source link without exposing instructions", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    try {
      await act(async () => root.render(createElement(NotificationMessage, { notification: {
        ...projectNotification, summary: undefined, notificationKind: "handoff", title: "Browser checklist review",
        content: "Original handoff instructions",
      } })));
      const row = el.querySelector<HTMLButtonElement>("button.notification-message-heading")!;
      expect(row.textContent).toContain("Browser checklist review");
      const source = el.querySelector<HTMLAnchorElement>(".notification-message-source")!;
      expect(source.textContent).toContain("From Build navigation");
      expect(source.getAttribute("href")).toBe("/?chat=thread-chat");
      expect(row.contains(source)).toBe(false);
      await act(async () => source.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
      expect(row.getAttribute("aria-expanded")).toBe("false");
      expect(el.textContent).not.toContain("Original handoff instructions");
      await act(async () => row.click());
      expect(row.getAttribute("aria-expanded")).toBe("true");
      expect(el.textContent).toContain("Open Build navigation");
      expect(el.textContent).not.toContain("Original handoff instructions");
      await act(async () => row.click());
      expect(row.getAttribute("aria-expanded")).toBe("false");
      expect(el.textContent).not.toContain("Original handoff instructions");
    } finally {
      await act(async () => root.unmount());
      el.remove();
    }
  });
});

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key) {
      return values.get(key) ?? null;
    },
    key(index) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(key) {
      values.delete(key);
    },
    setItem(key, value) {
      values.set(key, value);
    },
  };
}
