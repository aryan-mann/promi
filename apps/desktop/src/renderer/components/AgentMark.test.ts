// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentMark, type AgentMarkState } from "./AgentMark.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let nextRafId = 1;
let rafQueue: Map<number, FrameRequestCallback>;
let rafRequestCount = 0;
let documentHidden = false;

function flushAnimationFrame(now: number): boolean {
  const entry = rafQueue.entries().next().value;
  if (!entry) return false;
  const [id, callback] = entry;
  rafQueue.delete(id);
  callback(now);
  return true;
}

function setDocumentHidden(hidden: boolean): void {
  documentHidden = hidden;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  nextRafId = 1;
  rafQueue = new Map();
  rafRequestCount = 0;
  documentHidden = false;

  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => documentHidden,
  });

  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    media: "(prefers-reduced-motion: reduce)",
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafRequestCount += 1;
    const id = nextRafId;
    nextRafId += 1;
    rafQueue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    rafQueue.delete(id);
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AgentMark animation scheduling", () => {
  it.each<AgentMarkState>(["idle", "done", "offline"])(
    "paints initial SVG attributes without starting requestAnimationFrame for steady state %s",
    (steadyState) => {
      act(() => {
        root.render(createElement(AgentMark, { state: steadyState, size: 24 }));
      });

      expect(rafRequestCount).toBe(0);
      expect(rafQueue.size).toBe(0);
      const glow = container.querySelector("[data-glow]");
      expect(glow?.getAttribute("fill")).toMatch(/^rgb\(/);
    },
  );

  it("animates while working, eases to idle, and stops ticking once converged", () => {
    act(() => {
      root.render(createElement(AgentMark, { state: "working", size: 24 }));
    });
    expect(rafQueue.size).toBe(1);

    let now = 16;
    for (let stepIndex = 0; stepIndex < 5; stepIndex += 1) {
      expect(flushAnimationFrame(now)).toBe(true);
      now += 16;
    }
    expect(rafQueue.size).toBe(1);

    // Transition to idle: eases over frames, then stops scheduling rAF once converged.
    act(() => {
      root.render(createElement(AgentMark, { state: "idle", size: 24 }));
    });

    let ticks = 0;
    while (rafQueue.size > 0 && ticks < 500) {
      flushAnimationFrame(now);
      now += 50;
      ticks += 1;
    }

    expect(ticks).toBeGreaterThan(1);
    expect(ticks).toBeLessThan(200);
    expect(rafQueue.size).toBe(0);
  });

  it("pauses requestAnimationFrame when document.hidden is true and resumes on visibilitychange", () => {
    act(() => {
      root.render(createElement(AgentMark, { state: "thinking", size: 24 }));
    });
    expect(rafQueue.size).toBe(1);

    setDocumentHidden(true);
    expect(rafQueue.size).toBe(0);

    // State changes while hidden must not restart the loop.
    act(() => {
      root.render(createElement(AgentMark, { state: "working", size: 24 }));
    });
    expect(rafQueue.size).toBe(0);

    // Becoming visible resumes animation for active marks.
    setDocumentHidden(false);
    expect(rafQueue.size).toBe(1);
  });
});
