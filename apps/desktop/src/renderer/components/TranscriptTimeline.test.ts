// @vitest-environment happy-dom
import type { AppInteraction, TranscriptItem } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { groupMessages } from "../transcript-groups.js";
import {
  availableHistoryTurns,
  TranscriptTimeline,
  uiInteractionsForGroup,
} from "./TranscriptTimeline.js";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./ui/message-scroller.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = undefined;
  }
  host?.remove();
  host = undefined;
  vi.restoreAllMocks();
});

function userMessage(id: string, text: string, timestamp: number): TranscriptItem {
  return {
    id,
    role: "user",
    content: [{ type: "text", text }],
    timestamp,
  };
}

function assistantMessage(id: string, text: string, timestamp: number, toolCallId?: string): TranscriptItem {
  return {
    id,
    role: "assistant",
    content: toolCallId
      ? [{ type: "toolCall", toolCallId, toolName: "ui", input: { kind: "html", html: "<p>Hi</p>" } }]
      : [{ type: "text", text }],
    model: { provider: "test", id: "test" },
    timestamp,
    status: "complete",
    stopReason: "stop",
  };
}

describe("TranscriptTimeline helpers", () => {
  it("counts available history turns cleanly across groups", () => {
    const groups = groupMessages([
      userMessage("u1", "First", 10),
      assistantMessage("a1", "Reply 1", 20),
      userMessage("u2", "Second", 30),
      assistantMessage("a2", "Reply 2", 40),
    ]);
    expect(availableHistoryTurns(groups)).toBe(2);
    expect(availableHistoryTurns([])).toBe(0);
    expect(availableHistoryTurns(groups.slice(1))).toBe(2);
  });

  it("narrows inline UI interactions to the owning assistant group with a shared empty list", () => {
    const groups = groupMessages([
      userMessage("u1", "Hello", 10),
      assistantMessage("a1", "With UI", 20, "call-ui-1"),
      userMessage("u2", "Next", 30),
      assistantMessage("a2", "Plain reply", 40),
    ]);
    const interaction: Extract<AppInteraction, { kind: "ui" }> = {
      id: "int-1",
      sessionId: "chat-1",
      kind: "ui",
      toolCallId: "call-ui-1",
      presentation: { kind: "html", html: "<p>Form</p>", interactive: true, token: "tok-1" },
    };
    const byToolCallId = new Map([[interaction.toolCallId, [interaction]]]);

    const userGroupList = uiInteractionsForGroup(groups[0]!, byToolCallId);
    const matchingAssistantList = uiInteractionsForGroup(groups[1]!, byToolCallId);
    const plainAssistantList = uiInteractionsForGroup(groups[3]!, byToolCallId);

    expect(matchingAssistantList).toEqual([interaction]);
    expect(userGroupList).toEqual([]);
    // Non-matching groups share the exact same empty array identity to preserve React.memo.
    expect(userGroupList).toBe(plainAssistantList);
  });
});

describe("TranscriptTimeline first-page history reveal & compaction markers", () => {
  it("reveals the first fetched history page immediately after scroll-top load and interleaves compaction markers", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    const liveMessages: TranscriptItem[] = [
      userMessage("live-u1", "Recent question", 1_000),
      assistantMessage("live-a1", "Recent answer", 2_000),
    ];
    const historyPage1: TranscriptItem[] = [
      userMessage("hist-u1", "Older question from page 1", 100),
      assistantMessage("hist-a1", "Older answer from page 1", 200),
    ];
    const onLoadOlder = vi.fn();

    let slotEl: HTMLDivElement | null = null;
    const intersectionCallbacks: IntersectionObserverCallback[] = [];
    const OriginalIntersectionObserver = globalThis.IntersectionObserver;
    class FakeIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = "";
      readonly scrollMargin = "";
      readonly thresholds = [0];
      private readonly callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
        intersectionCallbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords(): IntersectionObserverEntry[] { return []; }
    }
    globalThis.IntersectionObserver = FakeIntersectionObserver;
    try {
      const baseProps = {
        sessionId: "chat-1",
        messages: liveMessages,
        historyMessages: [] as TranscriptItem[],
        markers: [
          { id: "compact-older", type: "compaction" as const, timestamp: 500 },
          { id: "compact-live", type: "compaction" as const, timestamp: 2_500 },
        ],
        streaming: false,
        renderMode: "default" as const,
        models: [],
        branchActionsDisabled: false,
        hasOlderHistory: true,
        loadingOlder: false,
        olderLoadFailed: false,
        historyPageCount: 0,
        onLoadOlder,
        onRewind: () => undefined,
        onCopy: () => undefined,
        onReplay: () => undefined,
        uiInteractions: [] as Extract<AppInteraction, { kind: "ui" }>[],
        onRespond: async () => undefined,
      };

      const renderTimeline = (props: typeof baseProps, olderControlSlot: HTMLElement | null) =>
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(
            MessageScrollerProvider,
            { defaultScrollPosition: "end" },
            createElement(
              MessageScroller,
              null,
              createElement(
                MessageScrollerViewport,
                { preserveScrollOnPrepend: false },
                createElement("div", {
                  ref: (node: HTMLDivElement | null) => {
                    slotEl = node;
                  },
                  "data-testid": "history-slot",
                }),
                createElement(
                  MessageScrollerContent,
                  null,
                  createElement(TranscriptTimeline, { ...props, olderControlSlot }),
                ),
              ),
            ),
          ),
        );

      // Mount once to attach `slotEl`, set a realistic viewport height, then pass `slotEl` as `olderControlSlot`.
      act(() => {
        root!.render(renderTimeline(baseProps, null));
      });
      expect(slotEl).not.toBeNull();
      const viewport = slotEl!.parentElement as HTMLDivElement;
      Object.defineProperty(viewport, "clientHeight", { value: 600, configurable: true });
      viewport.scrollTop = 0;

      act(() => {
        root!.render(renderTimeline(baseProps, slotEl));
      });

      // Live compaction marker is interleaved inline; pre-live marker waits until page 1 loads.
      expect(host.textContent).toContain("Compacted");
      expect(host.textContent).not.toContain("Older question from page 1");

      // Simulate scrolling to top so OlderMessagesLoader's IntersectionObserver fires `revealOlder`.
      const observerCallback = intersectionCallbacks.at(-1);
      expect(observerCallback).toBeDefined();
      act(() => {
        observerCallback!(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      });
      expect(onLoadOlder).toHaveBeenCalledTimes(1);

      // Page 1 arrives from core: its turns must reveal immediately on the first load,
      // and the compaction marker between page 1 and the live window now renders in order.
      act(() => {
        root!.render(renderTimeline({
          ...baseProps,
          historyMessages: historyPage1,
          historyPageCount: 1,
          hasOlderHistory: false,
        }, slotEl));
      });

      const text = host.textContent ?? "";
      expect(text).toContain("Older question from page 1");
      expect(text).toContain("Older answer from page 1");
      expect(text.indexOf("Older answer from page 1")).toBeLessThan(text.indexOf("Compacted"));
      expect(text.indexOf("Compacted")).toBeLessThan(text.indexOf("Recent question"));
    } finally {
      globalThis.IntersectionObserver = OriginalIntersectionObserver;
      queryClient.clear();
    }
  });
});
