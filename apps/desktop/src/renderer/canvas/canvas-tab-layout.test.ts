import { describe, expect, it } from "vitest";

import {
  arrangeCanvasTabs,
  initialCanvasTabLayout,
  layoutWithPinnedTab,
  layoutWithoutPinnedTab,
  layoutWithTabOrder,
  moveCanvasTab,
  parseCanvasTabLayout,
  shiftCanvasTab,
  type CanvasTabLayout,
} from "./canvas-tab-layout.js";
import { canvasTab, type CanvasTab } from "./registry.js";
import { canvasRequest } from "./types.js";

const projectId = "123e4567-e89b-42d3-a456-426614174000";
const otherProjectId = "223e4567-e89b-42d3-a456-426614174000";
const notes = canvasTab(canvasRequest("file", { path: "/tmp/notes.md" }));
const report = canvasTab(canvasRequest("file", { path: "/tmp/report.html" }));
const titles = (tabs: readonly CanvasTab[]) => tabs.map((tab) => tab.title);
const layout = (
  order: CanvasTabLayout["order"],
  closed: CanvasTabLayout["closed"] = [],
  pinned: CanvasTabLayout["pinned"] = [],
): CanvasTabLayout => ({ order, closed, pinned });

describe("canvas tab layout", () => {
  it("reads the stored device layout, ignoring damage and unknown tabs", () => {
    expect(parseCanvasTabLayout(null)).toEqual(initialCanvasTabLayout);
    expect(parseCanvasTabLayout("{not json")).toEqual(initialCanvasTabLayout);
    expect(parseCanvasTabLayout('{"order":"todo"}')).toEqual(initialCanvasTabLayout);
    expect(parseCanvasTabLayout('{"order":["workspace","gone","workspace"],"closed":["todo","gone"]}'))
      .toEqual(layout(["workspace", "project", "todo", "promi"], ["todo"]));
    const stored = JSON.stringify({
      order: ["file:/tmp/notes.md", "todo", "workspace", "project"],
      closed: [],
      pinned: [
        notes.request,
        { kind: "todo", config: {} },
        { kind: "mcp_app", config: {} },
        { kind: "file", config: { path: "" } },
        report.request,
      ],
    });
    // Only valid, pinnable tabs survive; one missing from the order goes at the end.
    expect(parseCanvasTabLayout(stored)).toEqual(layout(
      ["file:/tmp/notes.md", "todo", "workspace", "project", "promi", "file:/tmp/report.html"],
      [],
      [notes.request, report.request],
    ));
  });

  it("starts a chat with the open default tabs in the device order", () => {
    expect(titles(arrangeCanvasTabs([], initialCanvasTabLayout, projectId))).toEqual(["Project", "Todo", "Workspace", "Promi"]);
    expect(titles(arrangeCanvasTabs([], initialCanvasTabLayout, undefined))).toEqual(["Todo", "Workspace", "Promi"]);
    expect(titles(arrangeCanvasTabs([], layout(["workspace", "todo", "project"], ["todo"]), projectId)))
      .toEqual(["Workspace", "Project"]);
  });

  it("keeps a chat's own tabs while closed or reopened defaults follow the device", () => {
    const chat = [...arrangeCanvasTabs([], initialCanvasTabLayout, undefined), notes];
    expect(titles(arrangeCanvasTabs(chat, initialCanvasTabLayout, undefined))).toEqual(["Todo", "Workspace", "Promi", "notes.md"]);

    const todoClosed = arrangeCanvasTabs([...chat, report], layout(["project", "todo", "workspace"], ["todo"]), undefined);
    expect(titles(todoClosed)).toEqual(["Workspace", "notes.md", "report.html"]);

    // Reopened Todo comes back beside Workspace, where it was, not after the chat's own tabs.
    expect(titles(arrangeCanvasTabs(todoClosed, initialCanvasTabLayout, undefined)))
      .toEqual(["Todo", "Workspace", "notes.md", "report.html", "Promi"]);

    // A device reorder made in another chat also applies here; notes.md stays after Workspace.
    expect(titles(arrangeCanvasTabs(chat, layout(["workspace", "project", "todo"]), undefined)))
      .toEqual(["Workspace", "notes.md", "Todo"]);
    // Tabs the user put first stay first.
    expect(titles(arrangeCanvasTabs([notes, ...chat.slice(0, 2)], layout(["workspace", "todo", "project"]), undefined)))
      .toEqual(["notes.md", "Workspace", "Todo"]);
  });

  it("shows only the current project's overview", () => {
    const elsewhere = arrangeCanvasTabs([], initialCanvasTabLayout, otherProjectId);
    const here = arrangeCanvasTabs(elsewhere, initialCanvasTabLayout, projectId);
    expect(here.map((tab) => tab.id)).toEqual([`project:${projectId}`, "todo", "workspace", "promi"]);
    expect(titles(arrangeCanvasTabs(here, initialCanvasTabLayout, undefined))).toEqual(["Todo", "Workspace", "Promi"]);
  });

  it("saves the dragged order of shown defaults and keeps the place of hidden ones", () => {
    const shown = [...arrangeCanvasTabs([], initialCanvasTabLayout, undefined), notes];
    const dragged = moveCanvasTab(shown, "workspace", "todo");
    expect(titles(dragged)).toEqual(["Workspace", "Todo", "Promi", "notes.md"]);
    // Project is not shown outside a project, so it stays first.
    expect(layoutWithTabOrder(initialCanvasTabLayout, dragged)).toEqual(layout(["project", "workspace", "todo", "promi"]));
  });

  it("shows a pinned tab in every chat beside its neighbours, and drops it when unpinned", () => {
    const here = [...arrangeCanvasTabs([], initialCanvasTabLayout, undefined), report, notes];
    expect(titles(here)).toEqual(["Todo", "Workspace", "Promi", "report.html", "notes.md"]);
    const pinned = layoutWithPinnedTab(initialCanvasTabLayout, here, notes.id);
    expect(pinned).toEqual(layout(["project", "todo", "workspace", "promi", notes.id], [], [notes.request]));
    expect(arrangeCanvasTabs(here, pinned, undefined).map((tab) => [tab.title, tab.pinned ?? false]))
      .toEqual([["Todo", false], ["Workspace", false], ["Promi", false], ["report.html", false], ["notes.md", true]]);

    const elsewhere = arrangeCanvasTabs([], pinned, projectId);
    expect(titles(elsewhere)).toEqual(["Project", "Todo", "Workspace", "Promi", "notes.md"]);
    // Dragging the pinned tab first in one chat moves it first everywhere.
    const reordered = layoutWithTabOrder(pinned, moveCanvasTab(elsewhere, notes.id, `project:${projectId}`));
    expect(titles(arrangeCanvasTabs(here, reordered, undefined))).toEqual(["notes.md", "Todo", "Workspace", "Promi", "report.html"]);

    expect(layoutWithPinnedTab(pinned, here, "todo")).toBe(pinned);
    const unpinned = layoutWithoutPinnedTab(reordered, notes.id);
    expect(unpinned).toEqual(layout(["project", "todo", "workspace", "promi"]));
    expect(titles(arrangeCanvasTabs(elsewhere, unpinned, projectId))).toEqual(["Project", "Todo", "Workspace", "Promi"]);
    // The chat that opened it before it was pinned keeps it, as its own tab again.
    const kept = arrangeCanvasTabs(arrangeCanvasTabs(here, reordered, undefined), unpinned, undefined);
    expect(kept.map((tab) => [tab.title, tab.pinned ?? false])).toEqual([["notes.md", false], ["Todo", false], ["Workspace", false], ["Promi", false], ["report.html", false]]);
  });

  it("moves tabs by drag target or one step at a time", () => {
    const tabs = [...arrangeCanvasTabs([], initialCanvasTabLayout, undefined), notes, report];
    expect(titles(moveCanvasTab(tabs, "todo", undefined))).toEqual(["Workspace", "Promi", "notes.md", "report.html", "Todo"]);
    expect(titles(moveCanvasTab(tabs, report.id, "workspace"))).toEqual(["Todo", "report.html", "Workspace", "Promi", "notes.md"]);
    expect(titles(shiftCanvasTab(tabs, "workspace", 1))).toEqual(["Todo", "Promi", "Workspace", "notes.md", "report.html"]);
    expect(titles(shiftCanvasTab(tabs, "workspace", -1))).toEqual(["Workspace", "Todo", "Promi", "notes.md", "report.html"]);
    expect(titles(shiftCanvasTab(tabs, "todo", -1))).toEqual(titles(tabs));
    expect(titles(shiftCanvasTab(tabs, report.id, 1))).toEqual(titles(tabs));
  });
});
