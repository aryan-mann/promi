import { undoDepth } from "@codemirror/commands";
import { Compartment, EditorSelection, type EditorState } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import {
  blockPreviewField,
  inlineDecorations,
  lineDecorations,
  scanBlocks,
  setEditorFocused,
  taskToggleChange,
} from "./live-preview.js";
import {
  createMarkdownEditorState,
  markdownEditorSnapshot,
  serializeMarkdownDocument,
  type MarkdownEditorConfig,
} from "./markdown-editor.js";
import {
  chatMarkupRanges,
  displayMathRanges,
  frontmatterRange,
  inlineMathRanges,
  markdownLineEndings,
  minimalChange,
  resolveMarkdownTarget,
  toggleInlineMarker,
} from "./markdown-text.js";

function config(content: string, overrides: Partial<MarkdownEditorConfig> = {}): MarkdownEditorConfig {
  return {
    lineEndings: markdownLineEndings(content),
    editable: true,
    live: true,
    label: "Edit notes.md",
    host: {
      documentPath: "/workspace/tasks/todo.md",
      loadImage: () => Promise.reject(new Error("not used")),
      openTarget: () => undefined,
    },
    onSave: () => undefined,
    onChange: () => undefined,
    ...overrides,
  };
}

function editorState(content: string, overrides: Partial<MarkdownEditorConfig> = {}): EditorState {
  return createMarkdownEditorState(content, config(content, overrides), {
    editable: new Compartment(),
    live: new Compartment(),
  });
}

function focusAt(state: EditorState, position: number): EditorState {
  return state.update({
    selection: EditorSelection.cursor(position),
    effects: setEditorFocused.of(true),
  }).state;
}

interface DecorationSummary {
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly widget?: string;
  readonly className?: string;
}

function summarize(state: EditorState, set: DecorationSet): DecorationSummary[] {
  const result: DecorationSummary[] = [];
  set.between(0, state.doc.length, (from, to, value) => {
    const spec = value.spec as { widget?: { constructor: { name: string } }; class?: string };
    result.push({
      from,
      to,
      text: state.sliceDoc(from, to),
      ...(spec.widget ? { widget: spec.widget.constructor.name } : {}),
      ...(spec.class ? { className: spec.class } : {}),
    });
  });
  return result;
}

function hiddenText(state: EditorState): string[] {
  return summarize(state, inlineDecorations(state, 0, state.doc.length))
    .filter((decoration) => !decoration.className && !decoration.widget)
    .map((decoration) => decoration.text);
}

describe("markdown file editor text fidelity", () => {
  const samples = {
    empty: "",
    lf: "# Title\n\n- [ ] TOKEN\n",
    noFinalNewline: "# Title\nTOKEN",
    crlf: "# Title\r\n\r\n- [ ] TOKEN\r\n",
    bomCrlf: "\uFEFF# Title\r\nTOKEN\r\n",
    mixed: "# Title\r\nline\nTOKEN\rnext\r\n",
    unicode: "# Caf\u00e9 \u{1F642} e\u0301\n\u00a0TOKEN\u2028tail\n",
    trailingSpaces: "line with hard break  \nTOKEN\t\n\n\n",
    chatMarkup: '<promi:ui version="1" id="x"><html:div>TOKEN</html:div></promi:ui>\n',
  } as const;

  it("classifies line endings", () => {
    expect(markdownLineEndings("a\nb")).toBe("lf");
    expect(markdownLineEndings("a\r\nb\r\n")).toBe("crlf");
    expect(markdownLineEndings("a\r\nb\n")).toBe("mixed");
    expect(markdownLineEndings("a\rb")).toBe("mixed");
    expect(markdownLineEndings("")).toBe("lf");
  });

  it.each(Object.entries(samples))("opens and serializes %s byte for byte", (_name, content) => {
    const state = editorState(content);
    expect(serializeMarkdownDocument(state, markdownLineEndings(content))).toBe(content);
  });

  it.each(Object.entries(samples).filter(([, content]) => content.includes("TOKEN")))(
    "changes only the edited text in %s",
    (_name, content) => {
      const state = editorState(content);
      const position = state.doc.toString().indexOf("TOKEN");
      expect(position).toBeGreaterThanOrEqual(0);
      const edited = state.update({ changes: { from: position, to: position + 5, insert: "done" } }).state;
      expect(serializeMarkdownDocument(edited, markdownLineEndings(content))).toBe(
        content.replace("TOKEN", "done"),
      );
    },
  );

  it("writes new lines with the file's own line ending", () => {
    const content = "one\r\ntwo\r\n";
    const state = editorState(content);
    const edited = state.update(state.replaceSelection("zero\n")).state;
    expect(serializeMarkdownDocument(edited, "crlf")).toBe("zero\r\none\r\ntwo\r\n");
  });

  it("restores unsaved undo history and cursor only for the same text", () => {
    const content = "# Notes\n";
    const edited = editorState(content).update({
      changes: { from: 8, insert: "more" },
      selection: EditorSelection.cursor(12),
    }).state;
    const snapshot = markdownEditorSnapshot(edited);
    const text = serializeMarkdownDocument(edited, "lf");
    const restored = createMarkdownEditorState(text, config(text), {
      editable: new Compartment(),
      live: new Compartment(),
    }, snapshot);
    expect(undoDepth(restored)).toBe(1);
    expect(restored.selection.main.head).toBe(12);

    const stale = createMarkdownEditorState("other", config("other"), {
      editable: new Compartment(),
      live: new Compartment(),
    }, snapshot);
    expect(serializeMarkdownDocument(stale, "lf")).toBe("other");
    expect(undoDepth(stale)).toBe(0);
  });

  it("computes the smallest replacement for a reload", () => {
    expect(minimalChange("same", "same")).toBeUndefined();
    expect(minimalChange("- [ ] a\n- [ ] b\n", "- [ ] a\n- [x] b\n")).toEqual({ from: 11, to: 12, insert: "x" });
    expect(minimalChange("aaa", "aaaa")).toEqual({ from: 3, to: 3, insert: "a" });
    expect(minimalChange("abc", "")).toEqual({ from: 0, to: 3, insert: "" });
  });
});

describe("markdown live preview", () => {
  it("renders formatting while unfocused and reveals syntax around the cursor", () => {
    const doc = "# Title\n\nSome **bold** and *it* and `code` and [link](https://example.com).\n";
    const state = editorState(doc);
    expect(hiddenText(state)).toEqual(["# ", "**", "**", "*", "*", "`", "`", "[", "](https://example.com)"]);

    const inBold = focusAt(state, doc.indexOf("bold") + 1);
    expect(hiddenText(inBold)).toEqual(["# ", "*", "*", "`", "`", "[", "](https://example.com)"]);

    const onHeading = focusAt(state, 3);
    expect(hiddenText(onHeading)).not.toContain("# ");
  });

  it("keeps source fully visible when the file is read only but still renders it", () => {
    const doc = "Some **bold** text\n";
    const state = focusAt(editorState(doc, { editable: false }), 7);
    expect(state.readOnly).toBe(true);
    expect(hiddenText(state)).toEqual(["**", "**"]);
  });

  it("shows clickable task checkboxes and toggles only the marker text", () => {
    const doc = "- [ ] write tests\n- [x] ship\n- plain\n";
    const state = editorState(doc);
    const widgets = summarize(state, inlineDecorations(state, 0, doc.length)).filter((item) => item.widget);
    expect(widgets.map((item) => [item.text, item.widget])).toEqual([
      ["- [ ]", "CheckboxWidget"],
      ["- [x]", "CheckboxWidget"],
      ["-", "BulletWidget"],
    ]);
    const change = taskToggleChange(state, 3);
    const toggled = state.update({ changes: change ?? [] }).state;
    expect(serializeMarkdownDocument(toggled, "lf")).toBe("- [x] write tests\n- [x] ship\n- plain\n");
    const back = toggled.update({ changes: taskToggleChange(toggled, doc.indexOf("ship")) ?? [] }).state;
    expect(serializeMarkdownDocument(back, "lf")).toBe("- [x] write tests\n- [ ] ship\n- plain\n");
    expect(taskToggleChange(state, doc.indexOf("plain"))).toBeUndefined();

    const lines = summarize(state, lineDecorations(state, 0, doc.length));
    expect(lines.filter((line) => line.className === "cm-md-task-done")).toHaveLength(1);
  });

  it("leaves chat cards and native forms as plain text", () => {
    const doc = [
      '<promi:ui version="1" id="form"><html:div>**not bold**</html:div><promi:submit label="Send" /></promi:ui>',
      "",
      'Inline <promi:attachment path="/tmp/a.png" /> and <promi:skill name="x" /> text.',
      "",
    ].join("\n");
    const state = editorState(doc);
    expect(summarize(state, inlineDecorations(state, 0, doc.length))).toEqual([]);
    expect(scanBlocks(state)).toEqual([]);
    expect(serializeMarkdownDocument(state, "lf")).toBe(doc);
  });

  it("renders tables and display math as blocks until the cursor enters them", () => {
    const doc = "| a | b |\n|---|---|\n| 1 | 2 |\n\n$$\nx^2\n$$\n\n```\n$$\nnot math\n$$\n```\n";
    const state = editorState(doc);
    expect(scanBlocks(state).map((block) => [block.kind, block.source])).toEqual([
      ["table", "| a | b |\n|---|---|\n| 1 | 2 |"],
      ["math", "x^2"],
    ]);
    const rendered = summarize(state, state.field(blockPreviewField).decorations).map((item) => item.widget);
    expect(rendered).toEqual(["TableWidget", "MathWidget"]);
    const editing = focusAt(state, 2);
    expect(summarize(editing, editing.field(blockPreviewField).decorations).map((item) => item.widget)).toEqual([
      "MathWidget",
    ]);
  });

  it("renders inline bracket math but never dollar math or math in code", () => {
    const doc = "Energy \\(E=mc^2\\) costs $5 and $6, code `\\(x\\)`.\n";
    const state = editorState(doc);
    const widgets = summarize(state, inlineDecorations(state, 0, doc.length)).filter((item) => item.widget);
    expect(widgets.map((item) => [item.text, item.widget])).toEqual([["\\(E=mc^2\\)", "MathWidget"]]);
  });

  it("shows front matter as quiet source without Markdown rendering", () => {
    const doc = "---\ntitle: **Plan**\n---\n# Heading\n";
    const state = editorState(doc);
    expect(hiddenText(state)).toEqual(["# "]);
    const lines = summarize(state, lineDecorations(state, 0, doc.length));
    expect(lines.filter((line) => line.className?.startsWith("cm-md-frontmatter"))).toHaveLength(3);
    expect(lines.some((line) => line.className?.includes("cm-md-hr-line"))).toBe(false);
  });
});

describe("markdown text helpers", () => {
  it("finds chat markup with its contents, including unclosed and self-closing tags", () => {
    const text = 'a <promi:ui id="x"><b>hi</b></promi:ui> b <promi:skill name="s" /> c <promi:open';
    expect(chatMarkupRanges(text).map((range) => text.slice(range.from, range.to))).toEqual([
      '<promi:ui id="x"><b>hi</b></promi:ui>',
      '<promi:skill name="s" />',
      "<promi:open",
    ]);
  });

  it("finds front matter only at the top of the file", () => {
    expect(frontmatterRange(["---", "a: 1", "---", "body"])).toEqual({ from: 0, to: 12 });
    expect(frontmatterRange(["---\r", "a: 1\r", "...\r", ""])).toEqual({ from: 0, to: 15 });
    expect(frontmatterRange(["body", "---", "a", "---"])).toBeUndefined();
    expect(frontmatterRange(["---", "never closed"])).toBeUndefined();
  });

  it("matches chat math rules", () => {
    expect(inlineMathRanges("a \\(x\\) b \\\\(y\\) `\\(z\\)`", 10)).toEqual([{ from: 12, to: 17, expression: "x" }]);
    expect(displayMathRanges(["\\[ a+b \\]", "$$", "c", "$$", "$$ unclosed"])).toEqual([
      { from: 0, to: 9, expression: "a+b" },
      { from: 10, to: 17, expression: "c" },
    ]);
  });

  it("resolves links relative to the document and keeps unsafe schemes in the editor", () => {
    const path = "/workspace/tasks/todo.md";
    expect(resolveMarkdownTarget("https://example.com/a", path)).toEqual({ kind: "external", url: "https://example.com/a" });
    expect(resolveMarkdownTarget("mailto:a@b.c", path)).toEqual({ kind: "external", url: "mailto:a@b.c" });
    expect(resolveMarkdownTarget("plan.md", path)).toEqual({ kind: "local", path: "/workspace/tasks/plan.md" });
    expect(resolveMarkdownTarget("../docs/My%20Notes.md#intro", path)).toEqual({
      kind: "local",
      path: "/workspace/docs/My Notes.md",
    });
    expect(resolveMarkdownTarget("/abs/file.ts#L10-L12", path)).toEqual({ kind: "local", path: "/abs/file.ts" });
    expect(resolveMarkdownTarget("file:///abs/x.md", path)).toEqual({ kind: "local", path: "/abs/x.md" });
    expect(resolveMarkdownTarget("javascript:alert(1)", path)).toBeUndefined();
    expect(resolveMarkdownTarget("#section", path)).toBeUndefined();
  });

  it("toggles inline markers around a selection", () => {
    expect(toggleInlineMarker("a word b", { from: 2, to: 6 }, "**")).toEqual({
      from: 2,
      to: 6,
      insert: "**word**",
      anchor: 4,
      head: 8,
    });
    expect(toggleInlineMarker("a **word** b", { from: 4, to: 8 }, "**")).toEqual({
      from: 2,
      to: 10,
      insert: "word",
      anchor: 2,
      head: 6,
    });
  });
});
