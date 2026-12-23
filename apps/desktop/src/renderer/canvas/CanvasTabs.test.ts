import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CanvasTabs } from "./CanvasTabs.js";
import { canvasTab } from "./registry.js";
import { canvasRequest } from "./types.js";

const handlers = {
  onSelect: () => undefined,
  onClose: () => undefined,
  onOpen: () => undefined,
  onReorder: () => undefined,
  onPin: () => undefined,
};

describe("canvas tabs", () => {
  it("lets the selected tab close, defaults included, and every tab be dragged", () => {
    const tabs = [
      canvasTab(canvasRequest("todo", {})),
      canvasTab(canvasRequest("file_tree", {})),
      canvasTab(canvasRequest("file", { path: "/tmp/notes.md" })),
    ];
    const todoActive = renderToStaticMarkup(createElement(CanvasTabs, { tabs, activeTabId: "todo", ...handlers }));
    expect(todoActive).toContain("Close Todo");
    expect(todoActive).not.toContain("Close Workspace");
    expect(todoActive).not.toContain("Close notes.md");
    expect(todoActive.match(/draggable="true"/g)).toHaveLength(3);
    expect(todoActive).toContain("Open canvas tab");

    const fileActive = renderToStaticMarkup(createElement(CanvasTabs, { tabs, activeTabId: "file:/tmp/notes.md", ...handlers }));
    expect(fileActive).toContain("Close notes.md");
    expect(fileActive).not.toContain("Close Todo");
    expect(fileActive).not.toContain('aria-label="Pinned"');

    const pinned = tabs.map((tab) => tab.defaultKey === undefined ? { ...tab, pinned: true as const } : tab);
    const pinnedMarkup = renderToStaticMarkup(createElement(CanvasTabs, { tabs: pinned, activeTabId: "todo", ...handlers }));
    expect(pinnedMarkup.match(/aria-label="Pinned"/g)).toHaveLength(1);
  });
});
