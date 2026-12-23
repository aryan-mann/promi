// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { captureHistoryAnchor, generationScrollAction, historyLookaheadPx, movedUpDuringGeneration, restoreHistoryAnchor } from "./conversation-scroll.js";

describe("conversation generation scrolling", () => {
  it("scrolls when generation starts and when an uninterrupted generation finishes", () => {
    expect(generationScrollAction(false, true, false)).toBe("start");
    expect(generationScrollAction(true, false, false)).toBe("finish");
  });

  it("does not scroll at completion after the user moved upward", () => {
    expect(generationScrollAction(true, false, true)).toBeUndefined();
    expect(movedUpDuringGeneration(800, 600, true)).toBe(true);
    expect(movedUpDuringGeneration(600, 800, true)).toBe(false);
    expect(movedUpDuringGeneration(800, 600, false)).toBe(false);
  });

  it("does nothing while the generation state is unchanged", () => {
    expect(generationScrollAction(false, false, false)).toBeUndefined();
    expect(generationScrollAction(true, true, false)).toBeUndefined();
  });
});


describe("earlier-message viewport", () => {
  it("prefetches up to two viewport heights ahead of the reader", () => {
    expect(historyLookaheadPx(440)).toBe(880);
    expect(historyLookaheadPx(0)).toBe(0);
  });

  function fixture() {
    const viewport = document.createElement("div");
    const content = document.createElement("div");
    content.dataset.slot = "message-scroller-content";
    viewport.append(content);
    const row = document.createElement("div");
    row.dataset.messageId = "reading";
    content.append(row);
    let y = 200;
    viewport.getBoundingClientRect = () => new DOMRect(0, 100, 500, 450);
    row.getBoundingClientRect = () => new DOMRect(0, 100 + y - viewport.scrollTop, 500, 120);
    return { viewport, row, prepend: (height: number) => { y += height; } };
  }

  it("keeps the same row and pixel offset after prepending, even in the top padding", () => {
    const { viewport, row, prepend } = fixture();
    viewport.scrollTop = 20;
    const anchor = captureHistoryAnchor(viewport);
    const top = row.getBoundingClientRect().top;
    prepend(680);
    restoreHistoryAnchor(viewport, anchor);
    expect(viewport.scrollTop).toBe(700);
    expect(row.getBoundingClientRect().top).toBe(top);
  });

  it("does not double-adjust a browser anchor, override another scroll, or jump to a removed row", () => {
    const { viewport, row, prepend } = fixture();
    const anchor = captureHistoryAnchor(viewport);
    prepend(300);
    viewport.scrollTop = 300;
    restoreHistoryAnchor(viewport, anchor);
    expect(viewport.scrollTop).toBe(300);
    const next = captureHistoryAnchor(viewport);
    viewport.scrollTop = 315;
    restoreHistoryAnchor(viewport, next);
    expect(viewport.scrollTop).toBe(315);
    const removed = captureHistoryAnchor(viewport);
    row.remove();
    restoreHistoryAnchor(viewport, removed);
    expect(viewport.scrollTop).toBe(315);
  });
});
