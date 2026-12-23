import { describe, expect, it } from "vitest";

import {
  canSendPendingMessageNow,
  orderPendingWorkItems,
  reorderPendingWorkIds,
} from "./PendingWork.js";

const items = [{ id: "one" }, { id: "two" }, { id: "three" }];

describe("canSendPendingMessageNow", () => {
  const message = {
    kind: "message" as const,
    id: "message",
    text: "Follow up",
    imageCount: 0,
    status: "queued" as const,
  };
  const command = {
    kind: "command" as const,
    id: "command",
    text: "/compact",
    imageCount: 0,
    status: "waiting" as const,
  };

  it("offers Send now only for a waiting message that would interrupt active work", () => {
    expect(canSendPendingMessageNow(message, true, false)).toBe(true);
    expect(canSendPendingMessageNow(message, false, false)).toBe(false);
    expect(canSendPendingMessageNow(message, true, true)).toBe(false);
    expect(canSendPendingMessageNow({ ...message, status: "sending" }, true, false)).toBe(false);
    expect(canSendPendingMessageNow(command, true, false)).toBe(false);
  });
});

describe("orderPendingWorkItems", () => {
  const pending = [
    { kind: "message" as const, id: "one", text: "First", imageCount: 0, status: "queued" as const },
    { kind: "command" as const, id: "two", text: "/compact", imageCount: 0, status: "waiting" as const },
    { kind: "message" as const, id: "three", text: "Last", imageCount: 0, status: "queued" as const },
  ];

  it("shows a submitted order immediately and rejects incomplete local orders", () => {
    expect(orderPendingWorkItems(pending, ["three", "two", "one"]).map((item) => item.id)).toEqual([
      "three", "two", "one",
    ]);
    expect(orderPendingWorkItems(pending, ["three", "missing", "one"])).toBe(pending);
    expect(orderPendingWorkItems(pending, ["three", "one"])).toBe(pending);
  });
});

describe("reorderPendingWorkIds", () => {
  it("moves an item before or after a mixed pending-work target", () => {
    expect(reorderPendingWorkIds(items, "one", "three", true)).toEqual([
      "two", "three", "one",
    ]);
    expect(reorderPendingWorkIds(items, "three", "one", false)).toEqual([
      "three", "one", "two",
    ]);
  });

  it("does not submit stale or unchanged orders", () => {
    expect(reorderPendingWorkIds(items, "missing", "one", false)).toBeUndefined();
    expect(reorderPendingWorkIds(items, "one", "missing", false)).toBeUndefined();
    expect(reorderPendingWorkIds(items, "two", "one", true)).toBeUndefined();
  });
});
