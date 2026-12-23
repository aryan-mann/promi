import { CHAT_SNOOZE_INDEFINITE, type ChatMetadata } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { recentChatAvatar, recentChatStatus, selectRecentChats } from "./recent-chat-rail.js";

function chat(id: string, lastMessageAt: number, overrides: Partial<ChatMetadata> = {}): ChatMetadata {
  return {
    id, title: id, kind: "chat", tags: [], archived: false, trustedDirectories: [],
    createdAt: 1, updatedAt: lastMessageAt, lastMessageAt, messageCount: 1, needsAttention: false,
    ...overrides,
  };
}

// Temporary chats never enter the public chats resource; no renderer-only temporary flag exists.
describe("recent rail selection", () => {
  it("takes five normal visible chats by message time, not edit time or pin state", () => {
    const chats = [
      chat("old-pinned", 1, { pinned: true, updatedAt: 10_000 }),
      chat("second", 8), chat("third", 7), chat("fourth", 6), chat("fifth", 5),
      chat("sixth", 4), chat("first", 9),
      chat("archived", 99, { archived: true }),
      chat("main", 98, { kind: "profile" }),
      chat("snoozed", 97, { snoozedTill: 101 }),
      chat("indefinite", 96, { snoozedTill: CHAT_SNOOZE_INDEFINITE }),
    ];
    const originalOrder = chats.map((item) => item.id);
    expect(selectRecentChats(chats, 100).map((item) => item.id)).toEqual([
      "first", "second", "third", "fourth", "fifth",
    ]);
    expect(chats.map((item) => item.id)).toEqual(originalOrder);
  });

  it("keeps archived and snoozed project members out until the project returns", () => {
    const chats = [chat("coordinator", 10), chat("worker", 9), chat("standalone", 8)];
    const projects = [{ id: "project", coordinatorChatId: "coordinator", archived: false, snoozedTill: 101 }];
    const threads = [{ projectId: "project", chatId: "worker" }];
    expect(selectRecentChats(chats, 100, projects, threads).map((item) => item.id)).toEqual(["standalone"]);
    expect(selectRecentChats(chats, 101, projects, threads).map((item) => item.id)).toEqual(["coordinator", "worker", "standalone"]);
    expect(selectRecentChats(chats, 102, [{ ...projects[0]!, archived: true }], threads).map((item) => item.id)).toEqual(["standalone"]);
  });

  it("returns expired snoozes at their deadline and orders ties deterministically", () => {
    const chats = [chat("b", 5), chat("a", 5, { snoozedTill: 100 })];
    expect(selectRecentChats(chats, 99).map((item) => item.id)).toEqual(["b"]);
    expect(selectRecentChats(chats, 100).map((item) => item.id)).toEqual(["a", "b"]);
    expect(selectRecentChats([], 100)).toEqual([]);
  });
});

describe("recent rail status", () => {
  it.each([
    { waitingForUser: false, running: false, needsAttention: false, expected: "idle" },
    { waitingForUser: false, running: false, needsAttention: true, expected: "attention" },
    { waitingForUser: false, running: true, needsAttention: false, expected: "running" },
    { waitingForUser: false, running: true, needsAttention: true, expected: "running" },
    { waitingForUser: true, running: false, needsAttention: false, expected: "waiting" },
    { waitingForUser: true, running: false, needsAttention: true, expected: "waiting" },
    { waitingForUser: true, running: true, needsAttention: false, expected: "waiting" },
    { waitingForUser: true, running: true, needsAttention: true, expected: "waiting" },
  ])("presents $expected for waiting=$waitingForUser running=$running attention=$needsAttention", ({ expected, ...input }) => {
    expect(recentChatStatus(input)).toBe(expected);
  });
});

describe("recent rail avatar", () => {
  it("uses the saved emoji without deriving an invented emoji from the title", () => {
    expect(recentChatAvatar(chat("Homepage", 1, { emoji: { value: "🧪", setBy: "user" } }))).toBe("🧪");
    expect(recentChatAvatar(chat("  homepage", 1))).toBe("H");
    expect(recentChatAvatar(chat("Homepage", 1, { emoji: { value: null, setBy: "user" } }))).toBe("H");
  });
});
