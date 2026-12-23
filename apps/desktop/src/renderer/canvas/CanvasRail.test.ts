import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PanelsTopLeft } from "lucide-react";
import { describe, expect, it } from "vitest";

import { CanvasRail } from "./CanvasRail.js";
import { canvasTab, defaultCanvasTab } from "./registry.js";

describe("collapsed canvas shortcuts", () => {
  it("keeps open default tabs, built-in launchers and enabled plugin panels reachable", () => {
    const project = canvasTab({ kind: "project", config: { projectId: "11111111-1111-4111-8111-111111111111" } });
    const plugin = canvasTab({ kind: "plugin_panel", config: { plugin: "example", id: "preview", title: "Preview" } });
    const html = renderToStaticMarkup(createElement(CanvasRail, {
      defaultTabs: [project, ...(["todo", "workspace"] as const).flatMap((key) => defaultCanvasTab(key, undefined) ?? [])],
      activeTabId: project.id,
      extraLaunchers: [{ label: "Preview", description: "Example panel", icon: PanelsTopLeft, tab: plugin }],
      onOpen: () => {},
    }));
    for (const label of ["Project", "Todo", "Workspace", "Files", "Review changes", "Preview"]) {
      expect(html).toContain(`aria-label="${label}"`);
    }
    expect(html).toContain('data-kind="project" data-selected="true"');
    expect(html).toContain('data-kind="plugin_panel"');
  });
});
