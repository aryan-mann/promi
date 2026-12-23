import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ProjectHeading, ProjectPlan } from "./ProjectCanvas.js";

describe("Project heading", () => {
  it("puts the rename action on the name with no adjacent icon or separate button", () => {
    const markup = renderToStaticMarkup(createElement(ProjectHeading, {
      name: "Website redesign", onRename: () => undefined,
    }));
    expect(markup).toMatch(/<h1><button[^>]*>Website redesign<\/button><\/h1>/);
    expect(markup).not.toContain("<svg");
    expect((markup.match(/<button/g) ?? [])).toHaveLength(1);
  });
});

describe("Project plan", () => {
  it("renders Markdown headings, lists and emphasis rather than literal source text", () => {
    const markup = renderToStaticMarkup(createElement(ProjectPlan, {
      sessionId: "coordinator", content: "# Project plan\n\n## Threads\n\n- **Build** navigation\n- Review output",
    }));
    expect(markup).toContain('data-semantic-id="project-plan"');
    expect(markup).toContain("<h1>Project plan</h1>");
    expect(markup).toContain("<h2>Threads</h2>");
    expect(markup).toContain("<li><strong>Build</strong> navigation</li>");
    expect(markup).not.toContain("<pre");
  });
});
