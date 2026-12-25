// @vitest-environment happy-dom
import type { ChatMetadata } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ChatList,
  ChatSidebarHeader,
  chatMeta,
  hiddenSubthreadStatus,
  projectColorIndex,
} from "./ChatList.js";
import { SidebarViewPicker, readSidebarView, saveSidebarView } from "./SidebarViewPicker.js";
import { chatPresentationStatus, nextFocusExpiry, organizedSidebarEntries } from "../project-navigation.js";
import { visibilityAction } from "./ChatVisibilityAction.js";
import { NewChatButton } from "./UtilityBar.js";

function chat(id: string, lastMessageAt: number, updatedAt = lastMessageAt): ChatMetadata {
  return {
    id,
    title: id,
    kind: "chat",
    tags: [],
    archived: false,
    trustedDirectories: [],
    createdAt: 0,
    updatedAt,
    lastMessageAt,
    messageCount: 1,
    needsAttention: false,
  };
}

describe("Chats heading creation actions", () => {
  it.each([false, true])("distinguishes New project from New chat and preserves chat availability when disabled=%s", (disabled) => {
    const markup = renderToStaticMarkup(createElement(ChatSidebarHeader, {
      onNewProject: () => undefined,
      children: createElement(NewChatButton, { disabled, onCreate: () => undefined, className: "sidebar-new-chat" }),
    }));
    const projectButton = markup.match(/<button[^>]*aria-label="New project"[^>]*>[\s\S]*?<\/button>/)?.[0];
    const chatButton = markup.match(/<button[^>]*aria-label="New chat"[^>]*>[\s\S]*?<\/button>/)?.[0];
    expect(projectButton).toContain("lucide-folder-plus");
    expect(projectButton).not.toContain('disabled=""');
    expect(chatButton).toContain("lucide-plus");
    expect(chatButton).not.toContain("lucide-folder-plus");
    expect(chatButton?.includes('disabled=""')).toBe(disabled);
    expect(markup.indexOf('aria-label="New project"')).toBeLessThan(markup.indexOf('aria-label="New chat"'));
    expect(markup).not.toContain("Collapse chats");
  });
});

describe("chatPresentationStatus", () => {
  it.each([
    {
      label: "active work",
      input: { working: true, waitingForUser: false, needsAttention: false },
      expected: "working",
    },
    {
      label: "active work waiting for the user",
      input: { working: true, waitingForUser: true, needsAttention: false },
      expected: "attention",
    },
    {
      label: "an unread completed response",
      input: { working: false, waitingForUser: false, needsAttention: true },
      expected: "attention",
    },
    {
      label: "active work with an older unread completion",
      input: { working: true, waitingForUser: false, needsAttention: true },
      expected: "working",
    },
    {
      label: "idle viewed work",
      input: { working: false, waitingForUser: false, needsAttention: false },
      expected: undefined,
    },
  ])("shows $expected for $label", ({ input, expected }) => {
    expect(chatPresentationStatus(input)).toBe(expected);
  });
});

describe("flat sidebar views", () => {
  const now = Date.parse("2026-08-27T12:00:00Z");
  const hour = 3_600_000;
  function visible(chats: ChatMetadata[], view: "activity" | "focus", at = now) {
    const entries = organizedSidebarEntries([], [], chats, view, at, new Set(["working", "waiting"]), new Set(["waiting"]));
    const end = entries.findIndex(e => e.kind === "section");
    return entries.slice(0, end < 0 ? entries.length : end)
      .flatMap(e => e.kind === "chat" ? [e.chat.id] : []);
  }

  it("ranks attention, working, and the rest by most recent change without mutating chats", () => {
    const items = [chat("new", now), chat("waiting", 2), { ...chat("working", 1), needsAttention: true },
      { ...chat("unread", 3), needsAttention: true }, { ...chat("old", 4), pinned: true },
      { ...chat("main", now), kind: "profile" as const }, { ...chat("archived", now), archived: true },
      chat("updated", 1, now - 1), { ...chat("answered", 1), lastCompletedAt: now - 2 }];
    expect(visible(items, "activity")).toEqual(["unread", "waiting", "working", "new", "updated", "answered", "old"]);
    expect(items[0]?.id).toBe("new");
  });

  it("uses six hours first, then the last day only when the eligible list is empty", () => {
    const items = [chat("boundary", now - 6 * hour), chat("older", now - 7 * hour), chat("yesterday", now - 24 * hour + 1),
      chat("old", now - 24 * hour - 1), { ...chat("hidden", now), snoozedTill: now + 2 * hour, pinned: true }];
    expect(nextFocusExpiry(items, now)).toBe(now);
    expect(visible(items, "focus")).toEqual(["boundary"]);
    expect(visible(items, "focus", now + 1)).toEqual(["boundary", "older", "yesterday"]);
    expect(visible(items, "focus", now + 2)).toEqual(["boundary", "older"]);
    expect(visible([chat("stale", 1)], "focus")).toEqual([]);
  });

  it("restores snoozed chats on expiry without exempting pinned ones", () => {
    const items = [{ ...chat("active", now), pinned: true, snoozedTill: now + 1 }, chat("other", now - hour)];
    for (const view of ["activity", "focus"] as const) {
      expect(visible(items, view)).toEqual(["other"]);
      expect(visible(items, view, now + 1)).toEqual(["active", "other"]);
    }
  });
});

describe("SidebarViewPicker", () => {
  it("keeps the old Focus preference until a view is chosen", () => {
    localStorage.setItem("promi-recent-chats-only", "true");
    try {
      expect(readSidebarView()).toBe("focus");
      saveSidebarView("activity");
      expect(readSidebarView()).toBe("activity");
    } finally {
      localStorage.removeItem("promi-recent-chats-only");
      localStorage.removeItem("promi-sidebar-view");
    }
  });
  it.each(["default", "activity", "focus"] as const)("exposes exactly one selected view: %s", value => {
    const markup = renderToStaticMarkup(createElement(SidebarViewPicker, { value, onChange: () => undefined }));
    expect(markup.match(/role="radio"/g)).toHaveLength(3);
    expect(markup.match(/aria-checked="true"/g)).toHaveLength(1);
    for (const label of ["Default", "Activity", "Focus"]) expect(markup).toContain(`aria-label="${label}"`);
  });
});

describe("chatMeta", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps sidebar metadata to relative activity time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-27T12:00:00Z"));

    expect(chatMeta(Date.now() - 2 * 24 * 60 * 60 * 1_000)).toBe("2d ago");
    expect(chatMeta(Date.now())).toBe("just now");
  });
});

describe("projectColorIndex", () => {
  it("assigns a stable bounded project accent", () => {
    expect(projectColorIndex("project-one")).toBe(projectColorIndex("project-one"));
    expect(projectColorIndex("project-one")).toBeGreaterThanOrEqual(0);
    expect(projectColorIndex("project-one")).toBeLessThan(6);
  });
});

describe("hiddenSubthreadStatus", () => {
  it("surfaces the most urgent hidden sub-thread state, ignoring the open one", () => {
    const quiet = chat("quiet", 1);
    const unread = { ...chat("unread", 1), needsAttention: true };
    const busy = chat("busy", 1);
    expect(hiddenSubthreadStatus([quiet], new Set(), new Set(), undefined)).toBeUndefined();
    expect(hiddenSubthreadStatus([quiet, busy], new Set(["busy"]), new Set(), undefined)).toBe("working");
    expect(hiddenSubthreadStatus([busy, unread], new Set(["busy"]), new Set(), undefined)).toBe("attention");
    expect(hiddenSubthreadStatus([quiet], new Set(), new Set(["quiet"]), undefined)).toBe("attention");
    expect(hiddenSubthreadStatus([unread], new Set(), new Set(), "unread")).toBeUndefined();
  });
});

describe("background chat controls", () => {
  it("offers a reversible action for listed workers but not special chats", () => {
    const action = (item?: ChatMetadata) => visibilityAction(item, ["coordinator"]);
    expect(action(chat("worker", 1))?.visibility).toBe("background");
    expect(action({ ...chat("worker", 1), visibility: "background", visibilitySetBy: "model" })?.visibility).toBe("foreground");
    expect(action({ ...chat("main", 1), kind: "profile" })).toBeUndefined();
    expect(action(chat("coordinator", 1))).toBeUndefined();
    expect(action({ ...chat("old-run", 1), automationRun: true })).toBeUndefined();
    expect(action()).toBeUndefined();
  });

  it("keeps an open background worker behind a counted button until explicitly expanded", () => {
    const worker = { ...chat("Worker", 1), visibility: "background" as const, needsAttention: true };
    const queryClient = new QueryClient();
    const noop = () => {};
    const render = () => renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient },
      createElement(ChatList, { chats: [worker], activeChatId: worker.id, activeProjectId: undefined,
        projects: [{ id: "project", name: "Website", coordinatorChatId: "coord", createdAt: 1, updatedAt: 1,
          archived: false, directory: "" }],
        projectThreads: [{ chatId: worker.id, projectId: "project", name: "worker", goal: "", createdAt: 1 }],
        onOpenProject: noop, onSelect: noop, onRename: noop, onMarkUnread: noop, onSetPinned: noop,
        onArchive: noop, onDelete: noop })));
    try {
      queryClient.setQueryData(["core", "pending", "state", "chats"], { state: { workingSessionIds: [worker.id] } });
      const initial = render();
      expect(initial).toContain('aria-label="Show background threads (1)"');
      expect(initial).not.toContain("Worker");
      expect(initial).not.toContain("1 hidden");
      localStorage.setItem("promi-background-threads-expanded", "true");
      const expanded = render();
      expect(expanded).toContain('aria-label="Hide background threads (1)"');
      expect(expanded).toContain('aria-current="page"');
      expect(expanded).toContain('class="chat-project-context">Website');
      expect(expanded).toContain('data-status="idle"');
      expect(expanded).not.toContain('aria-label="Needs attention"');
      localStorage.setItem("promi-background-threads-expanded", "false");
      queryClient.setQueryData(["core", "pending", "state", "activity"], {
        state: { interactions: [{ sessionId: worker.id, kind: "confirm", title: "Allow?" }] },
      });
      const approval = render();
      expect(approval).toContain('data-status="waiting"');
      expect(approval).toContain('aria-label="Waiting for you"');
      expect(approval).toContain("1 needs you");
      expect(approval.match(/data-semantic-id="chat-navigation-row"/g)).toHaveLength(1);
      expect(worker.visibility).toBe("background");
    } finally {
      localStorage.removeItem("promi-background-threads-expanded");
      queryClient.clear();
    }
  });
});

describe("ChatList loading empty-state guard", () => {
  it("suppresses the empty-list flash while chats are still loading", () => {
    const queryClient = new QueryClient();
    const baseProps = {
      chats: [] as ChatMetadata[],
      projects: [],
      projectThreads: [],
      onOpenProject: () => undefined,
      onSelect: () => undefined,
      onRename: () => undefined,
      onMarkUnread: () => undefined,
      onSetPinned: () => undefined,
      onArchive: () => undefined,
      onDelete: () => undefined,
      activeProjectId: undefined,
      activeChatId: undefined,
    };
    const loadingMarkup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ChatList, { ...baseProps, loading: true }),
      ),
    );
    expect(loadingMarkup).not.toContain("Start a new chat with the + button.");

    const emptyMarkup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ChatList, { ...baseProps, loading: false }),
      ),
    );
    expect(emptyMarkup).toContain("Start a new chat with the + button.");
    queryClient.clear();
  });
});
