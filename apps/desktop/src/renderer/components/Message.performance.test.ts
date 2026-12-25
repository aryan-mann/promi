// @vitest-environment happy-dom
import type { TranscriptItem } from "@promi/protocol";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { collectAssistantRenderBlocks, type ToolWorkEntry } from "../assistant-work.js";
import type { AssistantWorkItem } from "../transcript-groups.js";
import { SimpleAssistantTurn } from "./SimpleAssistantTurn.js";
import {
  AssistantGroup,
  AssistantTurnMenu,
  sameAssistantTextProps,
  sameWorkProps,
} from "./Message.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    media: "(prefers-reduced-motion: reduce)",
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeTurn(streamingText: string): AssistantWorkItem[] {
  const firstAssistant: Extract<TranscriptItem, { role: "assistant" }> = {
    id: "assistant-1",
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Inspecting repository layout." },
      { type: "toolCall", toolCallId: "call-1", toolName: "read", input: { path: "README.md" } },
    ],
    model: { provider: "test", id: "test" },
    timestamp: 2_000,
    status: "complete",
    stopReason: "toolUse",
  };
  const toolResult: Extract<TranscriptItem, { role: "tool" }> = {
    id: "tool-1",
    role: "tool",
    toolCallId: "call-1",
    toolName: "read",
    input: { path: "README.md" },
    content: [{ type: "text", text: "Promi" }],
    timestamp: 3_000,
    status: "complete",
    isError: false,
  };
  const earlierText: Extract<TranscriptItem, { role: "assistant" }> = {
    id: "assistant-2",
    role: "assistant",
    content: [{ type: "text", text: "First completed paragraph." }],
    model: { provider: "test", id: "test" },
    timestamp: 4_000,
    status: "complete",
    stopReason: "toolUse",
  };
  const streamingAssistant: Extract<TranscriptItem, { role: "assistant" }> = {
    id: "assistant-3",
    role: "assistant",
    content: [{ type: "text", text: streamingText }],
    model: { provider: "test", id: "test" },
    timestamp: 5_000,
    status: "streaming",
  };
  return [firstAssistant, toolResult, earlierText, streamingAssistant];
}

describe("Message streaming memoization and Work collapse performance", () => {
  it("treats freshly reconstructed earlier blocks from collectAssistantRenderBlocks as structurally equal", () => {
    const turnA = makeTurn("Hel");
    // Preserve unchanged earlier item identities just like Chord's immutable replica.
    const turnB: AssistantWorkItem[] = [
      turnA[0]!,
      turnA[1]!,
      turnA[2]!,
      {
        ...(turnA[3] as Extract<TranscriptItem, { role: "assistant" }>),
        content: [{ type: "text", text: "Hello world" }],
      },
    ];

    const blocksA = collectAssistantRenderBlocks(turnA);
    const blocksB = collectAssistantRenderBlocks(turnB);
    const workA = blocksA[0];
    const workB = blocksB[0];
    const textA = blocksA[1];
    const textB = blocksB[1];
    const streamingA = blocksA[2];
    const streamingB = blocksB[2];

    expect(workA?.kind).toBe("work");
    expect(workB?.kind).toBe("work");
    expect(textA?.kind).toBe("text");
    expect(textB?.kind).toBe("text");
    expect(streamingA?.kind).toBe("text");
    expect(streamingB?.kind).toBe("text");

    if (
      workA?.kind !== "work" || workB?.kind !== "work" ||
      textA?.kind !== "text" || textB?.kind !== "text" ||
      streamingA?.kind !== "text" || streamingB?.kind !== "text"
    ) {
      throw new Error("Unexpected block kinds");
    }

    const onRespond = async () => {};
    expect(sameWorkProps(
      { entries: workA.entries, active: false, startedAt: 1_000, endedAt: 4_000, uiInteractions: [], onRespond },
      { entries: workB.entries, active: false, startedAt: 1_000, endedAt: 4_000, uiInteractions: [], onRespond },
    )).toBe(true);

    expect(sameAssistantTextProps(
      { parts: textA.parts, messageId: textA.messageId },
      { parts: textB.parts, messageId: textB.messageId },
    )).toBe(true);

    expect(sameAssistantTextProps(
      { parts: streamingA.parts, messageId: streamingA.messageId },
      { parts: streamingB.parts, messageId: streamingB.messageId },
    )).toBe(false);
  });

  it.each(["normal", "simple"])("keeps one display in place across work toggles and text deltas (%s)", (mode) => {
    const Turn = mode === "normal" ? AssistantGroup : SimpleAssistantTurn;
    const call = {
      type: "toolCall" as const, toolName: "promi_ui", toolCallId: "display",
      input: { type: "markdown", text: "**Display**" },
    };
    const turn: AssistantWorkItem[] = [{
      id: "assistant", role: "assistant", status: "complete", stopReason: "toolUse",
      timestamp: 2000, model: { provider: "test", id: "test" },
      content: [
        { type: "text", text: "Before" }, { type: "thinking", thinking: "Plan" },
        call, { type: "thinking", thinking: "Check" },
      ],
    }, {
      id: "result", role: "tool", status: "complete", isError: false, timestamp: 3000,
      toolCallId: call.toolCallId, toolName: call.toolName, input: {}, content: [], details: { presented: true },
    }];
    const render = (text: string) => act(() => {
      root.render(createElement(Turn, {
        items: [...turn, { role: "assistant", id: "continuation", timestamp: 4000, status: "streaming",
          model: { provider: "test", id: "test" }, content: [{ type: "text", text }] }],
        sessionId: "chat", responseState: "active", startedAt: 1000, models: [], branchActionsDisabled: false,
        onCopy: () => {}, onReplay: () => {}, uiInteractions: [], onRespond: async () => {},
      }));
    });
    render("After");
    const display = container.querySelector("strong");
    expect(display?.textContent).toBe("Display");
    expect(display?.closest(".work")).toBeNull();
    expect(container.textContent).toMatch(/Before.*Display.*After/);
    const toggles = container.querySelectorAll<HTMLButtonElement>(".work-summary");
    expect(toggles).toHaveLength(mode === "normal" ? 2 : 0);
    act(() => { toggles.forEach(button => button.click()); });
    if (mode === "normal") expect(container.textContent).toMatch(/Plan.*Display.*Check/);
    expect(container.textContent?.match(/Display/g)).toHaveLength(1);
    expect(container.querySelector(".tool-detail")).toBeNull();
    act(() => { toggles.forEach(button => button.click()); });
    render("After another delta");
    expect(container.querySelector("strong")).toBe(display);
  });

  it("avoids mounting non-interactive collapsed work details and ticks elapsed time in a leaf", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    const activeWorkOnly: AssistantWorkItem[] = [
      {
        id: "assistant-active",
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Deep thought." },
          { type: "toolCall", toolCallId: "call-read", toolName: "read", input: { path: "README.md" } },
        ],
        model: { provider: "test", id: "test" },
        timestamp: 10_000,
        status: "streaming",
      },
    ];

    act(() => {
      root.render(createElement(AssistantGroup, {
        items: activeWorkOnly,
        responseState: "active",
        startedAt: 9_000,
        models: [],
        branchActionsDisabled: false,
        onCopy: () => {},
        onReplay: () => {},
        uiInteractions: [],
        onRespond: async () => {},
      }));
    });

    expect(container.textContent).toContain("Working for 1s");
    // Non-interactive details stay unmounted while collapsed.
    expect(container.querySelector(".reasoning")).toBeNull();
    expect(container.querySelector(".tool-detail")).toBeNull();

    // Advance 3 seconds: leaf timer updates text without mounting collapsed details.
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(container.textContent).toContain("Working for 4s");
    expect(container.querySelector(".reasoning")).toBeNull();

    // Expanding mounts the details; collapsing unmounts non-interactive details again.
    const summaryButton = container.querySelector<HTMLButtonElement>(".work-summary");
    expect(summaryButton).not.toBeNull();
    act(() => {
      summaryButton?.click();
    });
    expect(container.querySelector(".reasoning")).not.toBeNull();
    expect(container.querySelector(".tool-detail")).not.toBeNull();

    act(() => {
      summaryButton?.click();
    });
    expect(container.querySelector(".reasoning")).toBeNull();
    expect(container.querySelector(".tool-detail")).toBeNull();
  });

  it("preserves mounted inline UI tool state across work collapse once opened", () => {
    const uiEntry: ToolWorkEntry = {
      kind: "tool",
      id: "call-ui-1",
      content: {
        type: "toolCall",
        toolCallId: "call-ui-1",
        toolName: "ui",
        input: { kind: "html", title: "Interactive widget", html: "<p>Hello</p>" },
      },
      result: undefined,
      status: "complete",
    };
    const items: AssistantWorkItem[] = [
      {
        id: "assistant-ui",
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Showing HTML" },
          uiEntry.content,
        ],
        model: { provider: "test", id: "test" },
        timestamp: 2_000,
        status: "complete",
        stopReason: "toolUse",
      },
    ];

    act(() => {
      root.render(createElement(AssistantGroup, {
        items,
        responseState: "latest",
        startedAt: 1_000,
        models: [],
        branchActionsDisabled: false,
        onCopy: () => {},
        onReplay: () => {},
        uiInteractions: [],
        onRespond: async () => {},
      }));
    });

    // Starts collapsed with nothing mounted.
    expect(container.querySelector('[data-semantic-id="inline-ui-activity"]')).toBeNull();

    const summaryButton = container.querySelector<HTMLButtonElement>(".work-summary");
    act(() => {
      summaryButton?.click();
    });
    const iframeBeforeCollapse = container.querySelector("iframe");
    expect(iframeBeforeCollapse).not.toBeNull();
    expect(container.querySelector(".reasoning")).not.toBeNull();

    // Collapse: non-interactive reasoning unmounts, while the inline UI iframe stays mounted.
    act(() => {
      summaryButton?.click();
    });
    expect(container.querySelector(".reasoning")).toBeNull();
    expect(container.querySelector("iframe")).toBe(iframeBeforeCollapse);
  });

  it("defers computing copy text in AssistantTurnMenu until requested", () => {
    const getCopyText = vi.fn(() => "Copied response");
    const onCopy = vi.fn();

    act(() => {
      root.render(createElement(AssistantTurnMenu, {
        hasCopyText: true,
        getCopyText,
        models: [],
        branchActionsDisabled: false,
        onCopy,
        onReplay: () => {},
        children: createElement("div", null, "Body"),
      }));
    });

    // Rendering the menu never invokes getCopyText eagerly.
    expect(getCopyText).not.toHaveBeenCalled();
  });
});
