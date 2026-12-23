import type { TranscriptItem } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  conversationTimeline,
  groupMessages,
  latestTurnWindowStart,
  responseIssue,
  responseDurationSeconds,
  sameMessageGroup,
  unreadDividerGroupId,
  type AssistantWorkItem,
} from "../transcript-groups.js";

const messages = [
  {
    id: "user-1",
    role: "user",
    content: [{ type: "text", text: "Look this up" }],
    timestamp: 1_000,
  },
  {
    id: "assistant-1",
    role: "assistant",
    content: [
      { type: "thinking", thinking: "I should inspect it." },
      { type: "toolCall", toolCallId: "call-1", toolName: "read", input: { path: "README.md" } },
    ],
    model: { provider: "test", id: "test" },
    timestamp: 2_000,
    status: "complete",
    stopReason: "toolUse",
  },
  {
    id: "tool-1",
    role: "tool",
    toolCallId: "call-1",
    toolName: "read",
    input: { path: "README.md" },
    content: [{ type: "text", text: "Promi" }],
    timestamp: 3_000,
    status: "complete",
    isError: false,
  },
  {
    id: "assistant-2",
    role: "assistant",
    content: [{ type: "text", text: "I found it." }],
    model: { provider: "test", id: "test" },
    timestamp: 4_000,
    status: "complete",
    stopReason: "stop",
  },
] satisfies TranscriptItem[];

describe("assistant response folding", () => {
  it("keeps calls, results, and continuations in one response", () => {
    const groups = groupMessages(messages);

    expect(groups).toHaveLength(2);
    expect(groups[1]).toMatchObject({
      kind: "assistant",
      startedAt: 1_000,
      items: [{ id: "assistant-1" }, { id: "tool-1" }, { id: "assistant-2" }],
    });
  });

  it("keeps notifications as standalone groups instead of assistant work", () => {
    const notification = {
      id: "notification-1",
      role: "notification" as const,
      source: { chatId: "source", title: "Daily digest" },
      title: "Build status",
      priority: "normal" as const,
      content: "Build passed.",
      timestamp: 4_500,
    };
    const groups = groupMessages([...messages, notification]);

    expect(groups.at(-1)).toEqual({
      kind: "notification",
      id: "notification-1",
      message: notification,
    });
    expect(groups.at(-2)).toMatchObject({ kind: "assistant" });
  });

  it("puts the unread divider before the first unread reply, including the notification that prompted it", () => {
    const notification = {
      id: "notification-1",
      role: "notification" as const,
      source: { chatId: "source", title: "Daily digest" },
      title: "Build status",
      priority: "normal" as const,
      content: "Build passed.",
      timestamp: 5_000,
    };
    const review = { ...messages[3]!, id: "assistant-3", timestamp: 6_000 } satisfies TranscriptItem;
    const groups = groupMessages([...messages, notification, review]);

    expect(unreadDividerGroupId(groups, 2_000)).toBe("assistant-1");
    // A reply that finished inside an earlier response marks that whole response.
    expect(unreadDividerGroupId(groups, 4_000)).toBe("assistant-1");
    expect(unreadDividerGroupId(groups, 6_000)).toBe("notification-1");
    expect(unreadDividerGroupId(groups, 7_000)).toBeUndefined();
  });

  it("reports at least one second for a completed response", () => {
    expect(responseDurationSeconds(1_000, 4_000)).toBe(3);
    expect(responseDurationSeconds(1_000, 1_000)).toBe(1);
  });

  it("keeps completed rows memoizable while the active item changes", () => {
    const previous = groupMessages(messages);
    const unchanged = groupMessages([...messages]);
    const updated = groupMessages([
      ...messages.slice(0, -1),
      {
        ...messages.at(-1)!,
        content: [{ type: "text" as const, text: "I found it. More text." }],
      },
    ]);

    expect(sameMessageGroup(previous[0]!, unchanged[0]!)).toBe(true);
    expect(sameMessageGroup(previous[1]!, unchanged[1]!)).toBe(true);
    expect(sameMessageGroup(previous[0]!, updated[0]!)).toBe(true);
    expect(sameMessageGroup(previous[1]!, updated[1]!)).toBe(false);
  });

  it("places compaction markers after the response they compacted", () => {
    const groups = groupMessages(messages);
    const timeline = conversationTimeline(groups, [
      { id: "compact-1", type: "compaction", timestamp: 4_500 },
    ]);

    expect(timeline.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "group:user-1",
      "group:assistant-1",
      "marker:compact-1",
    ]);
  });

  it("keeps complete latest turns in a bounded initial window", () => {
    const windowMessages = [1, 2, 3].flatMap((turn) => [
      {
        id: `user-${turn}`,
        role: "user" as const,
        content: [{ type: "text" as const, text: `Question ${turn}` }],
        timestamp: turn * 2,
      },
      {
        id: `assistant-${turn}`,
        role: "assistant" as const,
        content: [{ type: "text" as const, text: `Answer ${turn}` }],
        model: { provider: "test", id: "test" },
        timestamp: turn * 2 + 1,
        status: "complete" as const,
        stopReason: "stop" as const,
      },
    ]);
    const groups = groupMessages(windowMessages);

    expect(groups.slice(latestTurnWindowStart(groups, 2)).map((group) => group.id)).toEqual([
      "user-2",
      "assistant-2",
      "user-3",
      "assistant-3",
    ]);
    expect(latestTurnWindowStart(groups, 20)).toBe(0);
  });

  it("presents explicit aborts and the standard abort error as a stopped conversation", () => {
    expect(responseIssue([assistantFailure("abort", "This operation was aborted")], "latest"))
      .toEqual({ kind: "stopped", message: "Our conversation was interrupted." });
    const aborted = { ...assistantFailure("aborted", "Request was aborted"), status: "aborted" as const, stopReason: "aborted" as const };
    expect(responseIssue([aborted], "historical"))
      .toEqual({ kind: "stopped", message: "Our conversation was interrupted." });
    expect(responseIssue([aborted], "active")).toBeUndefined();
    expect(responseIssue([assistantFailure("real-error", "Transaction aborted because storage failed")], "latest")?.kind)
      .toBe("error");
  });

  it("does not ask for a retry while a turn is active or after a successful response", () => {
    const failure = assistantFailure("retry", "fetch failed");
    const answer: AssistantWorkItem = {
      id: "answer", role: "assistant", status: "complete", stopReason: "stop",
      timestamp: 2_000, model: failure.model, content: [{ type: "text", text: "Done." }],
    };
    expect(responseIssue([failure], "active")).toBeUndefined();
    expect(responseIssue([failure, answer], "latest")).toBeUndefined();
    expect(responseIssue([failure, answer], "historical")).toBeUndefined();
    expect(responseIssue([failure, assistantFailure("final", "Invalid model response")], "latest"))
      .toMatchObject({ message: "Something went wrong. Try again.", details: "Invalid model response" });
  });

  it("shows one notice for the final connection failure and only offers retry on the latest turn", () => {
    const failures = [
      assistantFailure("failure-1", "fetch failed"),
      assistantFailure("failure-2", "fetch failed"),
      assistantFailure("failure-3", "WebSocket error"),
    ];

    expect(responseIssue(failures, "historical")).toEqual({
      kind: "error",
      message: "A connection problem interrupted this response.",
      details: "WebSocket error",
      unresolved: false,
    });
    expect(responseIssue(failures, "latest")).toEqual({
      kind: "error",
      message: "❗ I lost connection while completing your request. Please try again.",
      details: "WebSocket error",
      unresolved: true,
    });
  });
});

function assistantFailure(id: string, errorMessage: string): Extract<AssistantWorkItem, { role: "assistant"; status: "error" }> {
  return {
    id,
    role: "assistant",
    content: [],
    model: { provider: "test", id: "test" },
    timestamp: 1_000,
    status: "error",
    stopReason: "error",
    errorMessage,
  };
}
