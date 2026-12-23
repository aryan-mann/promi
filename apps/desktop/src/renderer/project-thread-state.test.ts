import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ProjectThreadRing } from "./components/ProjectThreadRing.js";
import { MAX_INDIVIDUAL_SEGMENTS, threadRingSegments, threadStateSummary, type ThreadState } from "./project-thread-state.js";

describe("project thread ring", () => {
  it("gives each thread a segment, leading with threads that need the user", () => {
    const segments = threadRingSegments(["idle", "working", "attention", "working"]);
    expect(segments.map((segment) => segment.state)).toEqual(["attention", "working", "working", "idle"]);
    expect(segments.map((segment) => segment.start)).toEqual([0, 0.25, 0.5, 0.75]);
  });

  it("merges large projects into one arc per state", () => {
    const states: ThreadState[] = [...Array<ThreadState>(MAX_INDIVIDUAL_SEGMENTS).fill("idle"), "working"];
    expect(threadRingSegments(states).map(({ state, length }) => [state, length]))
      .toEqual([["working", 1 / 13], ["idle", 12 / 13]]);
  });

  it("summarizes activity for the tooltip and screen readers", () => {
    expect(threadStateSummary(["working", "working", "attention", "idle"])).toBe("2 running · 1 needs you · 1 idle");
    expect(threadStateSummary(["idle", "idle"])).toBe("All 2 threads idle");
    expect(threadStateSummary(["idle", "hidden", "hidden"])).toBe("1 idle · 2 hidden");
  });

  it("keeps hidden threads as trailing gray segments", () => {
    expect(threadRingSegments(["hidden", "working", "idle"]).map((segment) => segment.state))
      .toEqual(["working", "idle", "hidden"]);
  });

  it("colors the kite by the project chat's own state and summarizes both", () => {
    const active = renderToStaticMarkup(createElement(ProjectThreadRing, { states: ["working", "attention", "idle"], orchestrator: "working" }));
    expect(active).toContain('aria-label="Project chat running · 1 running · 1 needs you · 1 idle"');
    expect(active).toContain('class="project-thread-ring-orchestrator" data-state="working"');
    const empty = renderToStaticMarkup(createElement(ProjectThreadRing, { states: [], orchestrator: "idle" }));
    expect(empty).toContain("project-thread-ring-track");
    expect(empty).toContain('aria-label="Project chat idle · no threads"');
  });
});
