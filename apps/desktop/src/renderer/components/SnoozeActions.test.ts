import type { ChatMetadata, Project } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatList } from "./ChatList.js";
import { CustomSnoozeForm, SnoozeActionsProvider, SnoozeButtons } from "./SnoozeActions.js";
import { Dialog } from "./ui/dialog.js";

vi.mock("../app-state-query.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../app-state-query.js")>(),
  useCoreConnection: () => undefined,
}));

const now = 2_000_000_000;
const chat: ChatMetadata = { id: "thread", kind: "chat", title: "Snoozed thread", tags: [], archived: false,
  snoozedTill: now + 100_000, pinned: true, createdAt: 1, updatedAt: 1, lastMessageAt: 1,
  trustedDirectories: [], messageCount: 1, needsAttention: false };
const project: Project = { id: "123e4567-e89b-12d3-a456-426614174000", coordinatorChatId: "coord",
  name: "Website", directory: "/tmp/website", createdAt: 1, updatedAt: 1, archived: false };
const noop = () => {};
function render(children: ReactNode) {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, children));
}
function sidebar(overrides: Partial<ComponentProps<typeof ChatList>> = {}) {
  return createElement(ChatList, { chats: [chat], projects: [project],
    projectThreads: [{ projectId: project.id, chatId: chat.id, name: "build", goal: "Build", createdAt: 1 }],
    activeChatId: chat.id, activeProjectId: undefined, onOpenProject: noop,
    onSelect: noop, onRename: noop, onMarkUnread: noop, onSetPinned: noop, onArchive: noop, onDelete: noop, ...overrides });
}

function storage(expanded = false) {
  const data = new Map<string, string>([["promi-recent-chats-only", "true"]]);
  if (expanded) data.set("promi-snoozed-expanded", "true");
  vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value) });
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("shared snooze UI", () => {
  it.each(["chat", "project"] as const)("provides all presets, Custom and explicit Unsnooze for %s on mobile", (kind) => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const html = render(createElement(SnoozeActionsProvider, { onComplete: noop,
      children: createElement(SnoozeButtons, { target: { kind, id: "item", snoozedTill: now + 100 } }) }));
    for (const label of ["1 hour", "6 hours", "1 day", "6 days", "1 week", "Next Monday", "Next Friday", "Custom…", "Unsnooze"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('role="group" aria-label="Snooze"');
    expect(html).toContain('type="button"');
  });

  it("labels local date/time inputs and exposes an explicit submit/cancel pair", () => {
    const html = render(createElement(SnoozeActionsProvider, { onComplete: noop,
      children: createElement(Dialog, { open: true }, createElement(CustomSnoozeForm, { target: { kind: "chat", id: "item" } })) }));
    expect(html).toContain('type="date"');
    expect(html).toContain('type="time"');
    expect(html).toMatch(/<label for="[^"]+-date">Date<\/label>/);
    expect(html).toMatch(/<label for="[^"]+-time">Time<\/label>/);
    expect(html).toContain("local timezone");
    expect(html).toContain('type="submit"');
    expect(html).toContain("Cancel");
  });
});

describe("Snoozed sidebar disclosure", () => {
  it("shows each section count, including collapsed sections, without counting project threads twice", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    storage();
    localStorage.setItem("promi-recent-chats-only", "false");
    localStorage.setItem("promi-collapsed-sidebar-sections", JSON.stringify(["Pinned", "Projects", "Chats"]));
    const html = render(sidebar({ chats: [chat,
      { ...chat, id: "pinned", snoozedTill: undefined },
      { ...chat, id: "plain", snoozedTill: undefined, pinned: false }], projectThreads: [] }));
    for (const label of ["Pinned", "Projects", "Chats", "Snoozed"]) {
      expect(html).toContain(`${label} (1)`);
      expect(html).toContain(`aria-label="Show ${label.toLowerCase()} (1)"`);
    }
    expect(html).not.toContain('data-semantic-id="chat-navigation-row"');
    expect(html).not.toContain('data-semantic-id="project-navigation-row"');
  });

  it("shows a project's remaining time on its children while preserving longer independent deadlines", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    storage(true);
    const day = 24 * 60 * 60 * 1_000;
    const inherited = { ...chat, snoozedTill: undefined };
    const longer = { ...chat, id: "longer", snoozedTill: now + 9 * day };
    const html = render(sidebar({ chats: [inherited, longer],
      projects: [{ ...project, snoozedTill: now + 29 * 60 * 60 * 1_000 }],
      projectThreads: [inherited, longer].map((item) => ({ projectId: project.id, chatId: item.id,
        name: item.id, goal: "Build", createdAt: 1 })) }));
    expect(html).toContain("Snoozed (1)");
    expect(html.match(/>in 1 day<\/span>/g)).toHaveLength(2);
    expect(html).toContain(">in 1 week</span>");
    expect(html.match(/data-semantic-id="chat-navigation-row"/g)).toHaveLength(2);
    expect(html.match(/data-semantic-id="project-navigation-row"/g)).toHaveLength(1);
    expect(html).not.toContain("ago</span>");
    expect(inherited.snoozedTill).toBeUndefined();
    expect(longer.snoozedTill).toBe(now + 9 * day);
  });

  it("starts collapsed with a counted keyboard button, even for the open chat", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    storage();
    const html = render(sidebar());
    expect(html).toContain('aria-label="Show snoozed (1)"');
    expect(html).toContain("Snoozed (1)");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-semantic-id="chat-navigation-row"');
    expect(html).not.toContain("sidebar-snoozed-hint");
    expect(html).not.toContain("1 snoozed");
  });

  it("retains expanded Snoozed under Focus, once, with project context and the active selection", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    storage(true);
    const html = render(sidebar());
    expect(html).toContain('aria-label="Hide snoozed (1)"');
    expect(html).toContain("Snoozed (1)");
    expect(html).toContain(">in 1 minute</span>");
    expect(html).toContain('title="Snoozed until ');
    expect(html).toContain('aria-expanded="true"');
    expect(html.match(/data-semantic-id="chat-navigation-row"/g)).toHaveLength(1);
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('class="chat-project-context">Website');
    expect(html).not.toContain('data-semantic-id="pinned-label"');
  });
});
