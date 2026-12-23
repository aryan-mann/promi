import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ToolStatusIcon } from "./ToolStatusIcon.js";

describe("tool status indicator", () => {
  it("animates only while the tool is running", () => {
    const running = renderToStaticMarkup(createElement(ToolStatusIcon, { status: "in-progress" }));
    expect(running).toMatch(/<svg[^>]*class="[^"]*\bspin\b/);
    expect(running).toContain('aria-label="Tool status: in progress"');

    for (const status of ["complete", "error"] as const) {
      const settled = renderToStaticMarkup(createElement(ToolStatusIcon, { status }));
      expect(settled).not.toMatch(/<svg[^>]*class="[^"]*\bspin\b/);
      expect(settled).toContain(`aria-label="Tool status: ${status}"`);
    }
  });
});
