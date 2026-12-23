import { defaultKeymap, history, historyField, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder, type Command } from "@codemirror/view";
import { tags } from "@lezer/highlight";

import {
  chatMarkupField,
  editorFocusedField,
  frontmatterField,
  livePreview,
  markdownEditorHost,
  markdownLineStyles,
  type MarkdownEditorHost,
} from "./live-preview.js";
import { toggleInlineMarker, type MarkdownLineEndings } from "./markdown-text.js";

export interface MarkdownEditorConfig {
  readonly lineEndings: MarkdownLineEndings;
  readonly editable: boolean;
  readonly live: boolean;
  readonly label: string;
  readonly host: MarkdownEditorHost;
  readonly onSave: () => void;
  readonly onChange: (content: string) => void;
  readonly coarsePointer?: boolean;
}

/** Compartments the React wrapper reconfigures without recreating the editor or its history. */
export interface MarkdownEditorCompartments {
  readonly editable: Compartment;
  readonly live: Compartment;
}

/**
 * Serialize the document with the file's own line endings. Mixed files split only on LF, so their
 * carriage returns are still in the text and joining with LF reproduces the original bytes.
 */
export function serializeMarkdownDocument(state: EditorState, lineEndings: MarkdownLineEndings): string {
  return state.doc.sliceString(0, state.doc.length, lineEndings === "crlf" ? "\r\n" : "\n");
}

export function markdownEditorExtensions(
  config: MarkdownEditorConfig,
  compartments: MarkdownEditorCompartments,
): Extension {
  const lineEndings = config.lineEndings;
  return [
    lineEndings === "mixed" ? EditorState.lineSeparator.of("\n") : [],
    markdown({ base: markdownLanguage, addKeymap: false }),
    syntaxHighlighting(markdownHighlightStyle),
    history(),
    search({ top: true }),
    highlightSelectionMatches(),
    EditorView.lineWrapping,
    placeholder(config.editable ? "Start writing…" : ""),
    markdownEditorHost.of(config.host),
    editorFocusedField,
    frontmatterField,
    chatMarkupField,
    markdownLineStyles,
    keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          config.onSave();
          return true;
        },
      },
      { key: "Mod-b", run: toggleMarker("**") },
      { key: "Mod-i", run: toggleMarker("*") },
      ...markdownKeymap,
      ...searchKeymap,
      ...historyKeymap,
      indentWithTab,
      ...defaultKeymap,
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) config.onChange(serializeMarkdownDocument(update.state, lineEndings));
    }),
    EditorView.contentAttributes.of({
      spellcheck: "true",
      autocapitalize: "sentences",
    }),
    compartments.editable.of(editableExtensions(config.editable, config.label)),
    compartments.live.of(liveExtensions(config.live)),
    markdownEditorTheme(config.coarsePointer ?? false),
  ];
}

export function editableExtensions(editable: boolean, label: string): Extension {
  return [
    EditorState.readOnly.of(!editable),
    EditorView.editable.of(editable),
    EditorView.contentAttributes.of({ "aria-label": label }),
  ];
}

export function liveExtensions(live: boolean): Extension {
  return [
    live ? livePreview : [],
    EditorView.editorAttributes.of({ class: live ? "cm-md-live" : "cm-md-source" }),
  ];
}

export function createMarkdownEditorState(
  content: string,
  config: MarkdownEditorConfig,
  compartments: MarkdownEditorCompartments,
  snapshot?: unknown,
): EditorState {
  const extensions = markdownEditorExtensions(config, compartments);
  if (snapshot !== undefined) {
    try {
      const restored = EditorState.fromJSON(snapshot, { extensions }, { history: historyField });
      if (serializeMarkdownDocument(restored, config.lineEndings) === content) return restored;
    } catch {
      // A snapshot from an older editor shape is only an optimization; start from the text instead.
    }
  }
  return EditorState.create({ doc: content, extensions });
}

export function markdownEditorSnapshot(state: EditorState): unknown {
  return state.toJSON({ history: historyField });
}

function toggleMarker(marker: string): Command {
  return (view) => {
    if (view.state.readOnly) return false;
    const range = view.state.selection.main;
    const text = view.state.doc.sliceString(
      Math.max(0, range.from - marker.length),
      Math.min(view.state.doc.length, range.to + marker.length),
    );
    const offset = Math.max(0, range.from - marker.length);
    const edit = toggleInlineMarker(text, { from: range.from - offset, to: range.to - offset }, marker);
    view.dispatch({
      changes: { from: edit.from + offset, to: edit.to + offset, insert: edit.insert },
      selection: { anchor: edit.anchor + offset, head: edit.head + offset },
      userEvent: "input.format",
    });
    return true;
  };
}

const markdownHighlightStyle = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "650" },
  { tag: tags.strong, fontWeight: "650" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.monospace, fontFamily: "var(--mono)", fontSize: "0.92em" },
  { tag: [tags.link, tags.url], color: "var(--accent)" },
  { tag: tags.quote, color: "var(--text-dim)" },
  { tag: [tags.processingInstruction, tags.contentSeparator, tags.labelName], color: "var(--text-faint)" },
  { tag: [tags.comment, tags.meta], color: "var(--text-faint)" },
]);

function markdownEditorTheme(coarsePointer: boolean): Extension {
  return EditorView.theme({
    "&": {
      height: "100%",
      minHeight: "0",
      flex: "1",
      backgroundColor: "var(--bg)",
      color: "var(--text)",
      fontSize: coarsePointer ? "16px" : "13.5px",
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": {
      fontFamily: "var(--font)",
      lineHeight: "1.65",
      overflow: "auto",
    },
    "&.cm-md-source .cm-scroller": {
      fontFamily: "var(--mono)",
      fontSize: "0.88em",
      lineHeight: "1.6",
    },
    ".cm-content": {
      boxSizing: "border-box",
      width: "100%",
      maxWidth: "52rem",
      margin: "0 auto",
      padding: "18px 0 48px",
      caretColor: "var(--text)",
    },
    ".cm-line": { padding: "0 20px" },
    ".cm-placeholder": { color: "var(--text-faint)" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)" },
    ".cm-selectionMatch": { backgroundColor: "var(--accent-soft)" },
    ".cm-searchMatch": {
      backgroundColor: "color-mix(in srgb, var(--warning) 28%, transparent)",
      outline: "1px solid color-mix(in srgb, var(--warning) 55%, transparent)",
    },
    ".cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--warning) 50%, transparent)" },
    ".cm-panels": {
      backgroundColor: "var(--bg-raised)",
      color: "var(--text)",
      fontFamily: "var(--font)",
      fontSize: "12px",
    },
    ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border-soft)" },
    ".cm-panel input, .cm-panel button": {
      color: "var(--text)",
      font: "inherit",
    },
    ".cm-panel input[type=text], .cm-textfield": {
      border: "1px solid var(--border)",
      borderRadius: "6px",
      backgroundColor: "var(--bg)",
      padding: "2px 6px",
    },
    ".cm-button": {
      border: "1px solid var(--border)",
      borderRadius: "6px",
      backgroundImage: "none",
      backgroundColor: "var(--bg)",
    },
    "&.cm-md-live .cm-md-heading": { lineHeight: "1.3", letterSpacing: "-0.012em" },
    "&.cm-md-live .cm-md-heading-first": { paddingTop: "0.55em" },
    "&.cm-md-live .cm-md-heading-last": { paddingBottom: "0.2em" },
    "&.cm-md-live .cm-md-h1": { fontSize: "1.55em" },
    "&.cm-md-live .cm-md-h2": { fontSize: "1.3em" },
    "&.cm-md-live .cm-md-h3": { fontSize: "1.12em" },
    ".cm-md-quote": {
      borderLeft: "2px solid var(--border)",
      marginLeft: "20px",
      paddingLeft: "12px",
      color: "var(--text-dim)",
    },
    ".cm-md-plain, .cm-md-plain span": {
      color: "var(--text)",
      fontFamily: "inherit",
      fontSize: "inherit",
      fontStyle: "normal",
      fontWeight: "inherit",
      textDecoration: "none",
    },
    ".cm-md-frontmatter .cm-md-plain, .cm-md-frontmatter .cm-md-plain span": { color: "var(--text-faint)" },
    "&.cm-md-live .cm-md-code-line": {
      fontFamily: "var(--mono)",
      fontSize: "0.88em",
      backgroundColor: "var(--tool-bg)",
      borderLeft: "1px solid var(--border-soft)",
      borderRight: "1px solid var(--border-soft)",
      marginInline: "20px",
      paddingInline: "12px",
    },
    "&.cm-md-live .cm-md-code-line-first": {
      borderTop: "1px solid var(--border-soft)",
      borderTopLeftRadius: "8px",
      borderTopRightRadius: "8px",
      color: "var(--text-faint)",
    },
    "&.cm-md-live .cm-md-code-line-last": {
      borderBottom: "1px solid var(--border-soft)",
      borderBottomLeftRadius: "8px",
      borderBottomRightRadius: "8px",
      color: "var(--text-faint)",
    },
    ".cm-md-frontmatter": {
      fontFamily: "var(--mono)",
      fontSize: "0.85em",
      color: "var(--text-faint)",
    },
    ".cm-md-task-done": { color: "var(--text-dim)" },
    ".cm-md-link": {
      color: "var(--accent)",
      textDecoration: "underline",
      textDecorationColor: "color-mix(in srgb, var(--accent) 45%, transparent)",
      textUnderlineOffset: "3px",
    },
    ".cm-md-task": {
      display: "inline-flex",
      alignItems: "center",
      verticalAlign: "-0.12em",
      marginRight: "0.15em",
    },
    ".cm-md-task input": {
      width: "0.95em",
      height: "0.95em",
      margin: "0",
      accentColor: "var(--accent)",
      cursor: "pointer",
    },
    ".cm-md-task input:disabled": { cursor: "default" },
    ".cm-md-bullet": {
      display: "inline-block",
      width: "0.36em",
      height: "0.36em",
      margin: "0 0.32em 0.12em 0.2em",
      borderRadius: "50%",
      backgroundColor: "var(--text-faint)",
      verticalAlign: "middle",
    },
    ".cm-md-hr-rule": {
      display: "inline-block",
      width: "100%",
      borderTop: "1px solid var(--border-soft)",
      verticalAlign: "middle",
    },
    ".cm-md-image": { display: "inline-block", maxWidth: "100%", verticalAlign: "top" },
    ".cm-md-image img": {
      display: "block",
      maxWidth: "100%",
      maxHeight: "480px",
      height: "auto",
      margin: "0.3em 0",
      borderRadius: "8px",
    },
    ".cm-md-image-state": {
      color: "var(--text-faint)",
      fontSize: "0.9em",
      fontStyle: "italic",
    },
    ".cm-md-math-inline": { display: "inline-block", maxWidth: "100%", verticalAlign: "-0.08em" },
    ".cm-md-math-display": {
      padding: "0.4em 20px",
      overflowX: "auto",
      overflowY: "hidden",
      textAlign: "center",
    },
    ".cm-md-math-display .katex-display": { margin: "0" },
    // Table layout, borders and sideways scrolling come from the shared `.markdown-table` styles.
    ".cm-md-table": {
      padding: "0.3em 20px",
      cursor: "text",
    },
    ".cm-md-table .markdown-table": { margin: "0" },
    ".cm-md-table code": { fontFamily: "var(--mono)", fontSize: "0.92em" },
  });
}
