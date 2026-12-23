import { describe, expect, it } from "vitest";
import type { ChatMetadata } from "@promi/protocol";
import { activeChats } from "./chat-organization.js";

function chat(id: string, lastMessageAt: number, archived = false): ChatMetadata {
  return { id, title: id, kind: "chat", tags: [], archived, createdAt: 1,
    updatedAt: lastMessageAt, lastMessageAt, trustedDirectories: [], needsAttention: false, messageCount: 0 };
}

describe("chat organization", () => {
  it("keeps active chats newest-first and excludes archived chats", () => {
    expect(activeChats([chat("older", 10), chat("newer", 20), chat("archived", 30, true)]).map(chat => chat.id))
      .toEqual(["newer", "older"]);
  });
});
