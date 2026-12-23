import { describe, expect, it } from "vitest";
import type { ChatMetadata } from "@promi/protocol";
import { reusableEmptyChat } from "./new-chat-reuse.js";

const chat = (id: string, extra: Partial<ChatMetadata> = {}): ChatMetadata => ({
  id, title: id, kind: "chat", tags: [], archived: false, trustedDirectories: [],
  createdAt: 1, updatedAt: 1, lastMessageAt: 1, messageCount: 0, needsAttention: false, ...extra,
});
const none = { projects: [], projectThreads: [] };

describe("New chat reuse", () => {
  it("reopens the open chat when it is still empty, else the newest empty one", () => {
    const chats = [chat("old", { createdAt: 1 }), chat("new", { createdAt: 5 }), chat("used", { createdAt: 9, messageCount: 3 })];
    expect(reusableEmptyChat(chats, { ...none, activeChatId: "old" })).toBe("old");
    expect(reusableEmptyChat(chats, { ...none, activeChatId: "used" })).toBe("new");
  });

  it("never reuses a chat that was made for something else", () => {
    const chats = [
      chat("profile", { kind: "profile" }), chat("archived", { archived: true }), chat("tagged", { tags: ["work"] }),
      chat("child", { parentChatId: "p" }), chat("coordinator"), chat("thread"),
      // Used, though the count says otherwise: a reply finished, or a message came later.
      chat("answered", { lastCompletedAt: 50 }), chat("sent", { lastMessageAt: 60_000 }),
    ];
    expect(reusableEmptyChat(chats, { projects: [{ coordinatorChatId: "coordinator" }], projectThreads: [{ chatId: "thread" }] })).toBeUndefined();
  });
});
