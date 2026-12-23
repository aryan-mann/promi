import type { CanvasTextFileContent } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CanvasActionsProvider, type CanvasActions } from "./actions.js";
import { TableDocumentCanvas } from "./TableDocumentCanvas.js";

// The grid draws on a canvas in the browser; these tests cover the editor around it.
vi.mock("./table-editor/TableGrid.js", () => ({
  TableGrid: ({ label }: { label: string }) => createElement("div", { role: "region", "aria-label": label }),
}));

const canvas: CanvasActions = { sessionId: "chat", open: () => {}, openPath: () => {}, replace: () => {} };

function file(overrides: Partial<CanvasTextFileContent> = {}): CanvasTextFileContent {
  const content = overrides.content ?? "name,age\nCara,31\nAli,9\n";
  return {
    kind: "text",
    name: "people.csv",
    path: "/workspace/people.csv",
    content,
    size: content.length,
    truncated: false,
    writable: true,
    editable: true,
    revision: "0".repeat(64),
    ...overrides,
  };
}

function render(current: CanvasTextFileContent): string {
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(CanvasActionsProvider, {
        value: canvas,
        children: createElement(TableDocumentCanvas, { file: current, kind: "csv" }),
      })),
  );
}

describe("table file canvas", () => {
  it("opens a CSV file as an editable table", () => {
    const html = render(file());
    expect(html).toContain('data-semantic-id="table-file"');
    expect(html).toContain('role="toolbar" aria-label="Table"');
    expect(html).toContain('aria-label="Undo"');
    expect(html).toContain(">Rows");
    expect(html).toContain(">Columns");
    expect(html).toContain('aria-label="Show as text"');
    expect(html).toContain('aria-label="Save file"');
    expect(html).toContain('role="region" aria-label="Edit people.csv"');
    // The first row names the columns, so two data rows remain.
    expect(html).toContain(">2 rows<");
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain(">Edited<");
  });

  it("keeps large files viewable but read only", () => {
    const html = render(file({ editable: false, size: 2 * 1024 * 1024 }));
    expect(html).toContain('aria-label="Read only"');
    expect(html).toContain("open read only");
    expect(html).not.toContain('aria-label="Undo"');
    expect(html).not.toContain(">Rows");
    expect(html).toContain(">Columns");
    expect(html).toContain('aria-label="Filter rows"');
  });

  it("shows files cut off at the preview limit as text only", () => {
    const html = render(file({ editable: false, truncated: true, size: 30 * 1024 * 1024 }));
    expect(html).not.toContain('data-semantic-id="table-file"');
    expect(html).not.toContain('aria-label="Show as table"');
    expect(html).toContain('data-semantic-id="table-file-text-start"');
    expect(html).toContain("too large to open as a table");
  });

  it("shows only the start of a large table as read-only text", () => {
    vi.stubGlobal("localStorage", { getItem: () => "text", setItem: () => {} });
    try {
      const content = `a,b\n${Array.from({ length: 200_000 }, (_value, row) => `row${row},x\n`).join("")}`;
      const html = render(file({ content, size: content.length }));
      expect(html).toContain('data-semantic-id="table-file-text-start"');
      expect(html).toContain('aria-label="Show as table"');
      expect(html).not.toContain("<textarea");
      expect(html).toContain("row1000");
      expect(html).not.toContain("row199999");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("warns when quotes do not balance", () => {
    const html = render(file({ content: "a,b\n1,\"open\n2,3\n" }));
    expect(html).toContain('data-semantic-id="table-file-unbalanced-quotes"');
    expect(html).toContain("One row has an unmatched quote");
  });

  it("treats a first row of numbers as data", () => {
    expect(render(file({ content: "1,2\n3,4\n" }))).toContain(">2 rows<");
    expect(render(file({ content: "1,2\n3,4\n" }))).toContain('aria-pressed="false"');
  });
});
