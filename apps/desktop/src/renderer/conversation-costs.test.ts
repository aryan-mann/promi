import type { TranscriptItem, Usage } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { conversationTurnCosts, formatUsd } from "./conversation-costs.js";

function usage(cost: number, input = 100, output = 20): Usage {
  return {
    input,
    output,
    cacheRead: 10,
    cacheWrite: 5,
    totalTokens: input + output + 15,
    cost: {
      input: cost,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: cost,
    },
  };
}

describe("conversationTurnCosts", () => {
  it("groups assistant and tool costs under the preceding user message", () => {
    const transcript: TranscriptItem[] = [
      {
        id: "user-1",
        role: "user",
        content: [{ type: "text", text: "Research the deployment workflow" }],
        timestamp: 1,
      },
      {
        id: "assistant-1",
        role: "assistant",
        content: [],
        model: { provider: "example-provider", id: "gpt-5.6-sol" },
        usage: usage(0.12),
        timestamp: 2,
        status: "complete",
        stopReason: "toolUse",
      },
      {
        id: "tool-1",
        role: "tool",
        toolCallId: "call-1",
        toolName: "search",
        input: {},
        content: [{ type: "text", text: "result" }],
        usage: usage(0.03, 40, 5),
        timestamp: 3,
        status: "complete",
        isError: false,
      },
      {
        id: "user-2",
        role: "user",
        content: [{ type: "text", text: "Summarize it" }],
        timestamp: 4,
      },
      {
        id: "assistant-2",
        role: "assistant",
        content: [{ type: "text", text: "Summary" }],
        model: { provider: "example-provider", id: "gpt-5.6-sol" },
        usage: usage(0.04, 80, 15),
        timestamp: 5,
        status: "complete",
        stopReason: "stop",
      },
    ];

    expect(conversationTurnCosts(transcript)).toEqual([
      expect.objectContaining({
        id: "user-2",
        prompt: "Summarize it",
        cost: 0.04,
        inputTokens: 80,
      }),
      expect.objectContaining({
        id: "user-1",
        prompt: "Research the deployment workflow",
        cost: 0.15,
        inputTokens: 140,
      }),
    ]);
  });

  it("keeps pre-user profile usage as an opening response", () => {
    const assistant: TranscriptItem = {
      id: "assistant-1",
      role: "assistant",
      content: [{ type: "text", text: "Welcome" }],
      model: { provider: "example-provider", id: "gpt-5.6-sol" },
      usage: usage(0.005),
      timestamp: 1,
      status: "complete",
      stopReason: "stop",
    };

    expect(conversationTurnCosts([assistant])).toEqual([
      expect.objectContaining({
        id: "opening-assistant-1",
        prompt: "Opening response",
        cost: 0.005,
      }),
    ]);
  });
});

describe("formatUsd", () => {
  it("keeps useful precision for small model costs", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.00491)).toBe("$0.0049");
    expect(formatUsd(0.34)).toBe("$0.34");
  });
});
