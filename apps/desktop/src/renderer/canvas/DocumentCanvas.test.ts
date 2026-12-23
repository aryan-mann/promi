import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CanvasCode, canvasCodeLanguage, highlightCanvasCode } from "./CanvasCode.js";
import type { CanvasTextFileContent } from "@promi/protocol";

import { DocumentPreview, documentDraftKey, FileNotice } from "./DocumentCanvas.js";

describe("canvas code highlighting", () => {
  it("detects common languages from file names", () => {
    expect(canvasCodeLanguage("component.tsx")).toBe("typescript");
    expect(canvasCodeLanguage("script.py")).toBe("python");
    expect(canvasCodeLanguage("Dockerfile")).toBe("dockerfile");
    expect(canvasCodeLanguage("include/value.hpp")).toBe("cpp");
    expect(canvasCodeLanguage("README.unknown")).toBe("plaintext");
  });

  it("highlights code using escaped highlight.js markup", () => {
    const highlighted = highlightCanvasCode("const value = '<script>';", "example.ts");
    expect(highlighted).toContain("hljs-keyword");
    expect(highlighted).not.toContain("<script>");

    const markup = renderToStaticMarkup(createElement(CanvasCode, {
      content: "const value = 1;",
      name: "example.ts",
    }));
    expect(markup).toContain('data-lang="typescript"');
    expect(markup).toContain("hljs-keyword");
  });
});

describe("documentDraftKey", () => {
  it("isolates the same file path across chats", () => {
    expect(documentDraftKey("chat-a", "/workspace/notes.md")).not.toBe(
      documentDraftKey("chat-b", "/workspace/notes.md"),
    );
    expect(documentDraftKey("chat-a", "/workspace/notes.md")).not.toBe(
      documentDraftKey("chat-a", "/workspace/other.md"),
    );
  });
});

describe("large document previews", () => {
  const file = (overrides: Partial<CanvasTextFileContent>): CanvasTextFileContent => ({
    kind: "text",
    name: "report.html",
    path: "/workspace/report.html",
    content: "<p>start of the page",
    size: 25 * 1024 * 1024,
    truncated: true,
    writable: true,
    editable: false,
    revision: "0".repeat(64),
    ...overrides,
  });

  it("explains a cut-off page instead of rendering part of it", () => {
    const truncated = file({});
    const markup = renderToStaticMarkup(createElement(DocumentPreview, {
      kind: "html",
      file: truncated,
      content: truncated.content,
    }));
    expect(markup).toContain("report.html is 25.0 MB, over the 20.0 MB preview limit");
    expect(markup).not.toContain("<iframe");
    expect(markup).not.toContain("start of the page");
  });

  it("says when a file is cut off, or complete but too large to edit", () => {
    expect(renderToStaticMarkup(createElement(FileNotice, { file: file({}) })))
      .toContain("Showing the first 20.0 MB of 25.0 MB");
    expect(renderToStaticMarkup(createElement(FileNotice, {
      file: file({ size: 3 * 1024 * 1024, truncated: false }),
    }))).toContain("Files over 1.0 MB open read only");
    expect(renderToStaticMarkup(createElement(FileNotice, {
      file: file({ size: 100, truncated: false, editable: true }),
    }))).toBe("");
  });
});
