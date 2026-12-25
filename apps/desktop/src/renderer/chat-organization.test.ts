import { describe, expect, it } from "vitest";
import type { ChatMetadata } from "@promi/protocol";
import { newlyCompletedChats, completionTimes } from "./completion-notifications.js";
import { reusableEmptyChat } from "./new-chat-reuse.js";
import { selectRecentChats } from "./components/recent-chat-rail.js";
import { activeChats, fallbackChats } from "./chat-organization.js";

function chat(id: string, lastMessageAt: number, archived = false): ChatMetadata {
  return { id, title: id, kind: "chat", tags: [], archived, createdAt: 1,
    updatedAt: lastMessageAt, lastMessageAt, trustedDirectories: [], needsAttention: false, messageCount: 0 };
}

describe("chat organization", () => {
  it("never auto-opens, reuses or notifies for a background chat, including after bringing it back", () => {
    const worker = { ...chat("worker", 100), visibility: "background" as const, pinned: true };
    const regular = chat("regular", 1);
    expect(fallbackChats([worker, regular])).toEqual([regular]);
    expect(selectRecentChats([worker, regular], 100)).toEqual([regular]);
    expect(reusableEmptyChat([worker], { activeChatId: worker.id, projects: [], projectThreads: [] })).toBeUndefined();
    const done = { ...worker, lastCompletedAt: 101 };
    expect(newlyCompletedChats(completionTimes([worker]), [done])).toEqual([]);
    const restored = { ...done, visibility: "foreground" as const };
    expect(newlyCompletedChats(completionTimes([done]), [restored])).toEqual([]);
    expect(fallbackChats([restored])).toEqual([restored]);
  });

  it("keeps active chats newest-first and excludes archived chats", () => {
    expect(activeChats([chat("older", 10), chat("newer", 20), chat("archived", 30, true)]).map(chat => chat.id))
      .toEqual(["newer", "older"]);
  });
});
