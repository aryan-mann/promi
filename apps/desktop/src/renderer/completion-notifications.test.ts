import type { ChatMetadata } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  completionNotificationBody,
  completionTimes,
  newlyCompletedChats,
} from "./completion-notifications.js";

describe("completion notifications", () => {
  it("reports only completion timestamps that advance after the initial snapshot", () => {
    const initial = [chat("one", 10), chat("two", undefined)];
    const previous = completionTimes(initial);
    const next = [chat("one", 10), chat("two", 20), chat("three", 30)];

    expect(newlyCompletedChats(previous, next).map((entry) => entry.id)).toEqual(["two"]);
  });

  it("uses a bounded description with a useful fallback", () => {
    expect(completionNotificationBody(chat("one", 10))).toBe(
      "Promi finished responding.",
    );
    expect(completionNotificationBody({
      ...chat("two", 20),
      description: "x".repeat(220),
    })).toHaveLength(180);
  });
});

function chat(id: string, lastCompletedAt: number | undefined): ChatMetadata {
  return {
    id,
    title: id,
    kind: "chat",
    tags: [],
    archived: false,
    trustedDirectories: [],
    createdAt: 1,
    updatedAt: 1,
    lastMessageAt: lastCompletedAt ?? 1,
    messageCount: lastCompletedAt === undefined ? 0 : 2,
    ...(lastCompletedAt === undefined ? {} : { lastCompletedAt }),
    needsAttention: false,
  };
}
