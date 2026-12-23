import type {
  AssistantMessage,
  ToolCall,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { sessionHistoryItemSchema } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  boundedJsonArraySuffix,
  projectLiveTranscript,
} from "../src/core/chats/transcript-items.js";

describe("explicit internal prompt visibility", () => {
  const kickoff = "Internal setup prompt";
  const internalPrompts = [kickoff];
  const user = (text: string, timestamp: number): AgentMessage => ({ role: "user", content: text, timestamp });

  it("hides only an exact kickoff that opened the conversation", () => {
    const messages = [user(kickoff, 1), user("Hi Promi!", 2), user(kickoff, 3)];
    const shown = projectLiveTranscript(messages, 10, 10, {
      legacyInternalPrompts: internalPrompts,
    });
    expect(shown.map((item) => item.id)).toEqual(["m-1", "m-2"]);
    expect(projectLiveTranscript(messages, 10, 10)).toHaveLength(3);
  });

  it("never hides a different or extended first message", () => {
    const shown = projectLiveTranscript([user(`${kickoff} please`, 1)], 10, 10, {
      legacyInternalPrompts: internalPrompts,
    });
    expect(shown).toHaveLength(1);
  });
});

describe("transcript protocol projection", () => {
  it("keeps the newest contiguous suffix within a byte budget", () => {
    const items = [
      { id: "one", text: "a".repeat(20) },
      { id: "two", text: "b".repeat(20) },
      { id: "three", text: "c" },
    ];
    const latestTwoBytes = Buffer.byteLength(JSON.stringify(items.slice(1)));

    expect(boundedJsonArraySuffix(items, latestTwoBytes)).toEqual(items.slice(1));
    expect(boundedJsonArraySuffix(items, latestTwoBytes - 1)).toEqual(items.slice(2));
  });

  it("accounts for undefined values using JSON array semantics", () => {
    const items = [{ text: "older" }, undefined, { text: "latest" }];
    const suffixBytes = Buffer.byteLength(JSON.stringify(items.slice(1)));

    expect(boundedJsonArraySuffix(items, suffixBytes)).toEqual(items.slice(1));
  });

  it("returns an empty suffix when the newest item alone exceeds the budget", () => {
    expect(boundedJsonArraySuffix([{ text: "too large" }], 4)).toEqual([]);
  });

  it("passes through evolving provider usage metadata", () => {
    const usage = {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
      providerMetric: 7,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const assistant: AssistantMessage = {
      role: "assistant",
      content: [{ type: "text", text: "Cached response" }],
      api: "anthropic-messages",
      provider: "example-provider",
      model: "test",
      usage,
      stopReason: "stop",
      timestamp: 1,
    };

    const [item] = projectLiveTranscript([assistant], 20, 160);

    expect(sessionHistoryItemSchema.parse(item)).toMatchObject({
      role: "assistant",
      usage: { cacheWrite1h: 0, providerMetric: 7 },
    });
  });

  it("preserves unsafe tool integers as text so the snapshot remains CBOR-encodable", () => {
    const unsafePositive = Number.MAX_SAFE_INTEGER + 1;
    const unsafeNegative = Number.MIN_SAFE_INTEGER - 1;
    const call: ToolCall = {
      type: "toolCall",
      id: "call-1",
      name: "ticktick_list_projects",
      arguments: { sortOrder: unsafePositive, limit: 20 },
    };
    const assistant: AssistantMessage = {
      role: "assistant",
      content: [call],
      api: "openai-responses",
      provider: "example-provider",
      model: "test",
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: 1,
    };
    const result: ToolResultMessage = {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text", text: "projects" }],
      details: {
        mcpResult: {
          structuredContent: {
            projects: [
              { sortOrder: unsafePositive },
              { sortOrder: unsafeNegative },
            ],
          },
        },
      },
      isError: false,
      timestamp: 2,
    };

    expect(projectLiveTranscript([assistant, result] satisfies AgentMessage[], 20, 160)).toMatchObject([
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            input: { sortOrder: String(unsafePositive), limit: 20 },
          },
        ],
      },
      {
        role: "tool",
        input: { sortOrder: String(unsafePositive), limit: 20 },
        details: {
          mcpResult: {
            structuredContent: {
              projects: [
                { sortOrder: String(unsafePositive) },
                { sortOrder: String(unsafeNegative) },
              ],
            },
          },
        },
      },
    ]);
  });

  it("keeps a chat loadable when a provider puts a long reasoning signature in a tool call ID", () => {
    // Some providers append the model's thought signature to the tool call ID; a real Gemini chat
    // produced IDs over 10,000 characters, and its live snapshot stopped validating.
    const call: ToolCall = {
      type: "toolCall",
      id: `call_1407027__thought__${"A".repeat(10_079)}`,
      name: "bash",
      arguments: { command: "date" },
    };
    const assistant: AssistantMessage = {
      role: "assistant",
      content: [call],
      api: "openai-completions",
      provider: "example-provider",
      model: "gemini",
      usage: {
        input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: 1,
    };
    const result: ToolResultMessage = {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text", text: "Thu Oct 30" }],
      isError: false,
      timestamp: 2,
    };

    const projected = projectLiveTranscript([assistant, result] satisfies AgentMessage[], 20, 160);

    expect(projected).toHaveLength(2);
    for (const item of projected) expect(sessionHistoryItemSchema.safeParse(item).success).toBe(true);
  });

  it("caps the visible projection after including custom messages", () => {
    const messages: AgentMessage[] = Array.from({ length: 160 }, (_, index) => ({
      role: "user",
      content: [{ type: "text", text: `message ${String(index)}` }],
      timestamp: index,
    }));
    messages.splice(150, 0, notificationMessage(1_000), notificationMessage(1_001));

    const projected = projectLiveTranscript(messages, 1_000, 160);

    expect(projected).toHaveLength(160);
    expect(projected[0]?.id).toBe("m-2");
    expect(projected.filter((item) => item.role === "notification")).toHaveLength(2);
  });

  it("projects durable notification custom messages from structured details", () => {
    expect(projectLiveTranscript([notificationMessage(42)], 20, 160)).toEqual([{
      id: "m-0",
      role: "notification",
      source: { chatId: "source-chat", title: "Daily digest" },
      title: "Build status",
      priority: "high",
      content: "",
      timestamp: 42,
    }]);
  });
});

function notificationMessage(timestamp: number): AgentMessage {
  return {
    role: "custom",
    customType: "promi.notification",
    content: "<notification>context</notification>",
    display: true,
    details: {
      source: { chatId: "source-chat", title: "Daily digest" },
      title: "Build status",
      priority: "high",
      content: "**Build passed.**",
    },
    timestamp,
  };
}
