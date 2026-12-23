import { describe, expect, it } from "vitest";

import { nextUnreadCapture, type UnreadCapture } from "./unread-divider.js";

const empty: UnreadCapture = { chatId: undefined, divider: undefined };

describe("unread divider capture", () => {
  it("keeps the position read on opening after the view receipt clears the count", () => {
    const opened = nextUnreadCapture(empty, "main", { id: "main", unreadCount: 2, firstUnreadAt: 50 }, true);
    expect(opened.divider).toEqual({ count: 2, firstUnreadAt: 50 });
    expect(nextUnreadCapture(opened, "main", { id: "main" }, true)).toBe(opened);
  });

  it("waits for the chat's metadata and starts over when another chat opens", () => {
    expect(nextUnreadCapture(empty, "main", undefined, true)).toBe(empty);
    const opened = nextUnreadCapture(empty, "main", { id: "main", unreadCount: 1, firstUnreadAt: 9 }, true);
    const elsewhere = nextUnreadCapture(opened, "other", { id: "other", unreadCount: 4, firstUnreadAt: 3 }, false);
    expect(elsewhere).toEqual({ chatId: "other", divider: undefined });
    expect(nextUnreadCapture(elsewhere, "main", { id: "main" }, true)).toEqual({ chatId: "main", divider: undefined });
  });
});
