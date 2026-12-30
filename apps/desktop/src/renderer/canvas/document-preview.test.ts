import { describe, expect, it } from "vitest";

import {
  HTML_PREVIEW_SANDBOX,
  documentPreviewKind,
  documentViewStorageKey,
  initialDocumentView,
} from "./document-preview.js";

describe("document canvas preview", () => {
  it("recognizes previewable document extensions", () => {
    expect(documentPreviewKind("/tmp/report.html")).toBe("html");
    expect(documentPreviewKind("/tmp/report.HTM")).toBe("html");
    expect(documentPreviewKind("/tmp/README.md")).toBe("markdown");
    expect(documentPreviewKind("/tmp/notes.markdown")).toBe("markdown");
    expect(documentPreviewKind("/tmp/diagram.svg")).toBe("svg");
    expect(documentPreviewKind("/tmp/diagram.SVG")).toBe("svg");
    expect(documentPreviewKind("/tmp/Chart.TSX")).toBe("app");
    expect(documentPreviewKind("/tmp/Chart.ARTIFACT.tsx")).toBe("design");
    expect(documentPreviewKind("/tmp/Chart.artifact.jsx")).toBe("app");
    expect(documentPreviewKind("/tmp/Chart.artifact.tsx.backup.tsx")).toBe("app");
    expect(documentPreviewKind("/tmp/Chart.jsx")).toBe("app");
    expect(documentPreviewKind("/tmp/Chart.ts")).toBeUndefined();
    expect(documentPreviewKind("/tmp/Chart.jsx.txt")).toBeUndefined();
    expect(documentPreviewKind("/tmp/report.html.txt")).toBeUndefined();
    expect(documentPreviewKind("/tmp/notes.txt")).toBeUndefined();
  });

  it("opens editable Markdown for editing, HTML, SVG and apps as a preview, and remembers an explicit view", () => {
    expect(initialDocumentView("markdown", true)).toBe("edit");
    expect(initialDocumentView("html", true)).toBe("preview");
    expect(initialDocumentView("app", true)).toBe("preview");
    expect(initialDocumentView("design", true)).toBe("preview");
    expect(documentViewStorageKey("design")).not.toBe(documentViewStorageKey("app"));
    expect(initialDocumentView("app", false, "edit")).toBe("edit");
    expect(initialDocumentView("svg", true)).toBe("preview");
    expect(initialDocumentView("html", true, "edit")).toBe("edit");
    expect(initialDocumentView("markdown", false)).toBe("preview");
    expect(initialDocumentView(undefined, true)).toBe("edit");
    expect(initialDocumentView("markdown", true, "preview")).toBe("preview");
    expect(initialDocumentView("html", false, "edit")).toBe("edit");
    expect(documentViewStorageKey("markdown")).toBe("promi-canvas-document-view:markdown");
  });

  it("allows scripts without granting browser or app capabilities", () => {
    expect(HTML_PREVIEW_SANDBOX).toBe("allow-scripts");
    expect(HTML_PREVIEW_SANDBOX).not.toContain("allow-same-origin");
    expect(HTML_PREVIEW_SANDBOX).not.toContain("allow-forms");
    expect(HTML_PREVIEW_SANDBOX).not.toContain("allow-popups");
    expect(HTML_PREVIEW_SANDBOX).not.toContain("allow-top-navigation");
    expect(HTML_PREVIEW_SANDBOX).not.toContain("allow-downloads");
  });
});
