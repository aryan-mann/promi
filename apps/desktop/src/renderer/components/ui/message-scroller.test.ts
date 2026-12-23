// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  computeScrollableEdges,
  findFirstVisibleItem,
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./message-scroller.js";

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

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 400,
    width: 400,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

describe("MessageScroller O(1) / O(log N) layout helpers", () => {
  it("computes scrollable edges in O(1) without querying child layout", () => {
    expect(computeScrollableEdges({
      scrollTop: 0,
      scrollHeight: 2_000,
      clientHeight: 500,
      spacerHeight: 0,
      scrollEdgeThreshold: 5,
    })).toEqual({
      start: false,
      end: true,
    });

    // At the bottom with an active trailing spacer: still recognized as at end (end: false).
    expect(computeScrollableEdges({
      scrollTop: 1_200,
      scrollHeight: 2_000,
      clientHeight: 500,
      spacerHeight: 300,
      scrollEdgeThreshold: 5,
    })).toEqual({
      start: true,
      end: false,
    });

    // Content fits inside viewport without overflowing.
    expect(computeScrollableEdges({
      scrollTop: 0,
      scrollHeight: 400,
      clientHeight: 500,
      spacerHeight: 0,
      scrollEdgeThreshold: 5,
    })).toEqual({
      start: false,
      end: false,
    });
  });

  it("finds the first visible child in O(log N) getBoundingClientRect calls", () => {
    let rectCalls = 0;
    const itemCount = 200;
    const itemHeight = 50;
    const viewportTop = 0;
    const viewportBottom = 500;
    // Simulate scrolled down by 6,420px so child index 128 (top = -20, bottom = +30) is first visible.
    const scrollOffset = 6_420;
    const items: HTMLElement[] = [];

    for (let index = 0; index < itemCount; index += 1) {
      const child = document.createElement("div");
      child.dataset.messageId = `msg-${index}`;
      const top = index * itemHeight - scrollOffset;
      child.getBoundingClientRect = () => {
        rectCalls += 1;
        return rect(top, itemHeight);
      };
      items.push(child);
    }

    const found = findFirstVisibleItem(items, viewportTop, viewportBottom);
    expect(found?.dataset.messageId).toBe("msg-128");
    // Binary search over 200 items inspects ~log2(200) + 1 <= 11 elements, never all 200.
    expect(rectCalls).toBeLessThanOrEqual(11);
  });

  it("does not run per-child getBoundingClientRect scans on scroll when preserveScrollOnPrepend is false", () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    const children = Array.from({ length: 50 }, (_, index) =>
      createElement("div", { key: index, "data-item": index, "data-message-id": `msg-${index}` }, `Message ${index}`),
    );
    act(() => {
      root!.render(
        createElement(
          MessageScrollerProvider,
          { defaultScrollPosition: "end" },
          createElement(
            MessageScroller,
            null,
            createElement(
              MessageScrollerViewport,
              { preserveScrollOnPrepend: false },
              createElement(MessageScrollerContent, null, children),
            ),
          ),
        ),
      );
    });

    const viewport = host.querySelector('[data-slot="message-scroller-viewport"]') as HTMLDivElement;
    expect(viewport).not.toBeNull();
    Object.defineProperty(viewport, "scrollHeight", { value: 5_000, configurable: true });
    Object.defineProperty(viewport, "clientHeight", { value: 500, configurable: true });
    viewport.scrollTop = 1_200;

    let childRectReads = 0;
    for (const item of Array.from(host.querySelectorAll("[data-item]"))) {
      item.getBoundingClientRect = () => {
        childRectReads += 1;
        return rect(0, 50);
      };
    }

    act(() => {
      viewport.dispatchEvent(new Event("scroll"));
      viewport.scrollTop = 900;
      viewport.dispatchEvent(new Event("scroll"));
    });

    expect(childRectReads).toBe(0);
  });
});
