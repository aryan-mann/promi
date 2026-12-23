import { syntaxTree } from "@codemirror/language";
import {
  EditorState,
  Facet,
  StateEffect,
  StateField,
  type ChangeSpec,
  type Extension,
  type Range,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SafeMarkdown } from "../../components/SafeMarkdown.js";

import { renderMath } from "../../components/MarkdownMath.js";
import { markdownTableCellWrap } from "../../markdown-table.js";
import {
  chatMarkupRanges,
  displayMathRanges,
  frontmatterRange,
  overlapsAny,
  inlineMathRanges,
  resolveMarkdownTarget,
  toggledTaskMarker,
  type MarkdownLinkTarget,
  type MathRange,
  type TextRange,
} from "./markdown-text.js";

const MAX_FRONTMATTER_LINES = 200;

/** Host services the editor needs without depending on React or the core connection directly. */
export interface MarkdownEditorHost {
  readonly documentPath: string;
  loadImage(path: string, signal: AbortSignal): Promise<Blob>;
  openTarget(target: MarkdownLinkTarget): void;
}

export const markdownEditorHost = Facet.define<MarkdownEditorHost, MarkdownEditorHost | undefined>({
  combine: (values) => values[0],
});

export const setEditorFocused = StateEffect.define<boolean>();

/** Source stays hidden while the editor is unfocused, so a blurred or read-only file reads cleanly. */
export const editorFocusedField = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setEditorFocused)) return effect.value;
    }
    return value;
  },
  provide: () => EditorView.focusChangeEffect.of((_state, focusing) => setEditorFocused.of(focusing)),
});

/** Front matter is shown as quiet source and is excluded from Markdown rendering. */
export const frontmatterField = StateField.define<TextRange | undefined>({
  create: computeFrontmatter,
  update: (value, transaction) => (transaction.docChanged ? computeFrontmatter(transaction.state) : value),
});

/** Chat-only `<promi:...>` markup, which files always show as literal text. */
export const chatMarkupField = StateField.define<readonly TextRange[]>({
  create: (state) => chatMarkupRanges(state.doc.toString()),
  update: (value, transaction) =>
    transaction.docChanged ? chatMarkupRanges(transaction.state.doc.toString()) : value,
});

function withoutChatMarkup(state: EditorState, decorations: Range<Decoration>[]): Range<Decoration>[] {
  const chat = state.field(chatMarkupField, false);
  if (!chat?.length) return decorations;
  return decorations.filter((decoration) => {
    const line = state.doc.lineAt(decoration.from);
    const to = decoration.to > decoration.from ? decoration.to : Math.max(line.to, line.from + 1);
    return !overlapsAny(chat, decoration.from, to);
  });
}

function computeFrontmatter(state: EditorState): TextRange | undefined {
  const lines: string[] = [];
  const count = Math.min(state.doc.lines, MAX_FRONTMATTER_LINES);
  for (let number = 1; number <= count; number += 1) lines.push(state.doc.line(number).text);
  return frontmatterRange(lines);
}

/**
 * Rendering hides Markdown syntax only where the user is not editing. Read-only and unfocused
 * editors render everything; otherwise any selection touching a range reveals its source.
 */
export function selectionTouches(state: EditorState, from: number, to: number): boolean {
  if (state.readOnly || !state.field(editorFocusedField, false)) return false;
  return state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

function lineTouched(state: EditorState, position: number): boolean {
  const line = state.doc.lineAt(position);
  return selectionTouches(state, line.from, line.to);
}

const HEADING_NODE = /^(?:ATX|Setext)Heading([1-6])$/u;
const SKIPPED_BLOCKS = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock", "ProcessingInstructionBlock"]);

const plainText = Decoration.mark({ class: "cm-md-plain" });

/** Line-level styling shared by the live and source views. */
export function lineDecorations(state: EditorState, from: number, to: number): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const frontmatter = state.field(frontmatterField, false);
  const doc = state.doc;
  const addLines = (start: number, end: number, className: string): void => {
    const first = doc.lineAt(start).number;
    const last = doc.lineAt(Math.max(start, end)).number;
    for (let number = first; number <= last; number += 1) {
      const line = doc.line(number);
      if (line.to < from || line.from > to) continue;
      const edges = [
        number === first ? `${className}-first` : "",
        number === last ? `${className}-last` : "",
      ].filter(Boolean).join(" ");
      decorations.push(Decoration.line({ class: `${className} ${edges}`.trim() }).range(line.from));
    }
  };
  if (frontmatter) addLines(frontmatter.from, frontmatter.to, "cm-md-frontmatter");

  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (frontmatter && node.to <= frontmatter.to && node.name !== "Document") return false;
      const heading = HEADING_NODE.exec(node.name);
      if (heading) {
        addLines(node.from, node.to, `cm-md-heading cm-md-h${heading[1] ?? "1"}`);
        return false;
      }
      switch (node.name) {
        case "Blockquote":
          addLines(node.from, node.to, "cm-md-quote");
          return undefined;
        case "FencedCode":
        case "CodeBlock":
          addLines(node.from, node.to, "cm-md-code-line");
          return false;
        case "HorizontalRule":
          addLines(node.from, node.to, "cm-md-hr-line");
          return false;
        case "TaskMarker": {
          const marker = state.sliceDoc(node.from, node.to);
          if (marker !== "[ ]") {
            decorations.push(Decoration.line({ class: "cm-md-task-done" }).range(doc.lineAt(node.from).from));
          }
          return false;
        }
        default:
          return SKIPPED_BLOCKS.has(node.name) ? false : undefined;
      }
    },
  });
  const styled = withoutChatMarkup(state, decorations);
  // Chat markup and front matter read as literal text, without Markdown syntax colouring.
  for (const range of [...(frontmatter ? [frontmatter] : []), ...(state.field(chatMarkupField, false) ?? [])]) {
    const start = Math.max(range.from, from);
    const end = Math.min(range.to, to);
    if (end > start) styled.push(plainText.range(start, end));
  }
  return Decoration.set(styled, true);
}

export const markdownLineStyles = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = lineDecorations(view.state, view.viewport.from, view.viewport.to);
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState)) {
        this.decorations = lineDecorations(update.state, update.view.viewport.from, update.view.viewport.to);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const hidden = Decoration.replace({});

function hide(decorations: Range<Decoration>[], from: number, to: number): void {
  if (to > from) decorations.push(hidden.range(from, to));
}

function followedBySpace(state: EditorState, position: number): boolean {
  return state.sliceDoc(position, position + 1) === " ";
}

/** Inline rendering decorations for the given document range; exported for tests. */
export function inlineDecorations(state: EditorState, from: number, to: number): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const frontmatter = state.field(frontmatterField, false);
  const skipped: TextRange[] = [];
  if (frontmatter) skipped.push(frontmatter);

  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (frontmatter && node.to <= frontmatter.to && node.name !== "Document") return false;
      if (SKIPPED_BLOCKS.has(node.name) || node.name === "Table") {
        skipped.push({ from: node.from, to: node.to });
        return false;
      }
      if (node.name === "InlineCode") skipped.push({ from: node.from, to: node.to });
      return inlineNode(state, node, decorations);
    },
  });

  for (let position = state.doc.lineAt(from).from; position <= to;) {
    const line = state.doc.lineAt(position);
    for (const math of inlineMathRanges(line.text, line.from)) {
      if (skipped.some((range) => range.from <= math.to && range.to >= math.from)) continue;
      if (selectionTouches(state, math.from, math.to)) continue;
      decorations.push(
        Decoration.replace({ widget: new MathWidget(math.expression, false) }).range(math.from, math.to),
      );
    }
    position = line.to + 1;
  }
  return Decoration.set(withoutChatMarkup(state, decorations), true);
}

function inlineNode(
  state: EditorState,
  node: SyntaxNodeRef,
  decorations: Range<Decoration>[],
): boolean | undefined {
  switch (node.name) {
    case "HeaderMark": {
      const heading = node.node.parent;
      if (!heading?.name.startsWith("ATXHeading") || lineTouched(state, node.from)) return false;
      if (node.from === heading.from) {
        hide(decorations, node.from, node.to + (followedBySpace(state, node.to) ? 1 : 0));
      } else {
        const spaced = state.sliceDoc(node.from - 1, node.from) === " ";
        hide(decorations, node.from - (spaced ? 1 : 0), node.to);
      }
      return false;
    }
    case "EmphasisMark":
    case "StrikethroughMark": {
      const parent = node.node.parent;
      if (parent && !selectionTouches(state, parent.from, parent.to)) hide(decorations, node.from, node.to);
      return false;
    }
    case "CodeMark": {
      const parent = node.node.parent;
      if (parent?.name === "InlineCode" && !selectionTouches(state, parent.from, parent.to)) {
        hide(decorations, node.from, node.to);
      }
      return false;
    }
    case "Link":
      linkNode(state, node.node, decorations);
      return undefined;
    case "Image": {
      if (selectionTouches(state, node.from, node.to)) return undefined;
      const image = node.node;
      const url = image.getChild("URL");
      const close = childMarks(state, image).find((mark) => mark.text === "]");
      if (!url || !close) return undefined;
      const alt = state.sliceDoc(node.from + 2, close.from);
      decorations.push(
        Decoration.replace({ widget: new ImageWidget(state.sliceDoc(url.from, url.to), alt) }).range(node.from, node.to),
      );
      return false;
    }
    case "Autolink": {
      const url = node.node.getChild("URL");
      if (url) decorations.push(linkMark(state.sliceDoc(url.from, url.to)).range(url.from, url.to));
      if (!selectionTouches(state, node.from, node.to)) {
        for (const mark of childMarks(state, node.node)) hide(decorations, mark.from, mark.to);
      }
      return false;
    }
    case "URL": {
      const parent = node.node.parent?.name;
      if (parent !== "Link" && parent !== "Image" && parent !== "Autolink") {
        decorations.push(linkMark(state.sliceDoc(node.from, node.to)).range(node.from, node.to));
      }
      return false;
    }
    case "TaskMarker": {
      const listMark = node.node.parent?.parent?.getChild("ListMark");
      const start = listMark && listMark.to <= node.from ? listMark.from : node.from;
      if (!selectionTouches(state, start, node.to)) {
        const checked = state.sliceDoc(node.from, node.to) !== "[ ]";
        decorations.push(
          Decoration.replace({ widget: new CheckboxWidget(checked, state.readOnly) }).range(start, node.to),
        );
      }
      return false;
    }
    case "ListMark": {
      const item = node.node.parent;
      if (!item || item.getChild("Task") || item.parent?.name !== "BulletList") return false;
      if (!selectionTouches(state, node.from, node.to + 1)) {
        decorations.push(Decoration.replace({ widget: bulletWidget }).range(node.from, node.to));
      }
      return false;
    }
    case "QuoteMark":
      if (!lineTouched(state, node.from)) {
        hide(decorations, node.from, node.to + (followedBySpace(state, node.to) ? 1 : 0));
      }
      return false;
    case "HorizontalRule":
      if (!lineTouched(state, node.from)) {
        decorations.push(Decoration.replace({ widget: ruleWidget }).range(node.from, node.to));
      }
      return false;
    default:
      return undefined;
  }
}

interface MarkRange extends TextRange {
  readonly text: string;
}

function childMarks(state: EditorState, node: SyntaxNode): MarkRange[] {
  const marks: MarkRange[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "LinkMark") marks.push({ from: child.from, to: child.to, text: state.sliceDoc(child.from, child.to) });
  }
  return marks;
}

function linkNode(state: EditorState, link: SyntaxNode, decorations: Range<Decoration>[]): void {
  const marks = childMarks(state, link);
  const open = marks[0];
  const close = marks.find((mark) => mark.text === "]");
  if (!open || open.text !== "[" || !close) return;
  const url = link.getChild("URL");
  const href = url ? state.sliceDoc(url.from, url.to) : undefined;
  if (close.from > open.to) decorations.push(linkMark(href).range(open.to, close.from));
  if (selectionTouches(state, link.from, link.to)) return;
  hide(decorations, link.from, open.to);
  hide(decorations, close.from, link.to);
}

const OPEN_HINT = typeof navigator !== "undefined" && /Mac|iPhone|iPad/u.test(navigator.platform)
  ? "⌘-click to open"
  : "Ctrl-click to open";

function linkMark(href: string | undefined): Decoration {
  return Decoration.mark({
    class: "cm-md-link",
    attributes: href ? { "data-md-href": href, title: `${href}\n${OPEN_HINT}` } : {},
  });
}

interface BlockRange extends TextRange {
  readonly kind: "table" | "math";
  readonly source: string;
}

const CONTAINER_BLOCKS = new Set(["Document", "BulletList", "OrderedList", "ListItem", "Blockquote"]);

/** Tables and display equations span lines, so their rendered blocks come from state. */
export function scanBlocks(state: EditorState): readonly BlockRange[] {
  const blocks: BlockRange[] = [];
  const doc = state.doc;
  const frontmatter = state.field(frontmatterField, false);
  const skippedLines = new Set<number>();
  const skipLines = (from: number, to: number): void => {
    for (let number = doc.lineAt(from).number; number <= doc.lineAt(to).number; number += 1) {
      skippedLines.add(number - 1);
    }
  };
  if (frontmatter) skipLines(frontmatter.from, frontmatter.to);

  syntaxTree(state).iterate({
    enter(node) {
      if (CONTAINER_BLOCKS.has(node.name)) return undefined;
      if (SKIPPED_BLOCKS.has(node.name)) {
        skipLines(node.from, node.to);
        return false;
      }
      if (node.name === "Table" && !(frontmatter && node.from < frontmatter.to)) {
        const first = doc.lineAt(node.from);
        const last = doc.lineAt(node.to);
        if (first.from === node.from) {
          blocks.push({
            kind: "table",
            from: first.from,
            to: last.to,
            source: doc.sliceString(first.from, last.to),
          });
        }
        skipLines(node.from, node.to);
      }
      return false;
    },
  });

  const lines: string[] = [];
  for (const line of doc.iterLines()) lines.push(line);
  const maths: MathRange[] = displayMathRanges(lines, (index) => skippedLines.has(index));
  for (const math of maths) blocks.push({ kind: "math", from: math.from, to: math.to, source: math.expression });
  const chat = state.field(chatMarkupField, false) ?? [];
  return blocks
    .filter((block) => !overlapsAny(chat, block.from, block.to))
    .sort((left, right) => left.from - right.from);
}

function blockDecorations(state: EditorState, blocks: readonly BlockRange[]): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  for (const block of blocks) {
    if (selectionTouches(state, block.from, block.to)) continue;
    const widget = block.kind === "table" ? new TableWidget(block.source) : new MathWidget(block.source, true);
    decorations.push(Decoration.replace({ widget, block: true }).range(block.from, block.to));
  }
  return Decoration.set(decorations, true);
}

interface BlockPreview {
  readonly blocks: readonly BlockRange[];
  readonly decorations: DecorationSet;
}

export const blockPreviewField = StateField.define<BlockPreview>({
  create(state) {
    const blocks = scanBlocks(state);
    return { blocks, decorations: blockDecorations(state, blocks) };
  },
  update(value, transaction) {
    const treeChanged = syntaxTree(transaction.state) !== syntaxTree(transaction.startState);
    const blocks = transaction.docChanged || treeChanged ? scanBlocks(transaction.state) : value.blocks;
    const focusChanged = transaction.effects.some((effect) => effect.is(setEditorFocused));
    if (
      blocks === value.blocks
      && !transaction.selection
      && !focusChanged
      && !transaction.reconfigured
    ) {
      return value;
    }
    return { blocks, decorations: blockDecorations(transaction.state, blocks) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

const inlinePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = inlineDecorations(view.state, view.viewport.from, view.viewport.to);
    }

    update(update: ViewUpdate): void {
      const focusChanged = update.transactions.some((transaction) =>
        transaction.effects.some((effect) => effect.is(setEditorFocused)));
      if (
        update.docChanged
        || update.viewportChanged
        || update.selectionSet
        || focusChanged
        || syntaxTree(update.state) !== syntaxTree(update.startState)
        || update.transactions.some((transaction) => transaction.reconfigured)
      ) {
        this.decorations = inlineDecorations(update.state, update.view.viewport.from, update.view.viewport.to);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Open links on Cmd/Ctrl-click while editing, or on a plain click when the file is read only. */
const linkClicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    const target = event.target instanceof Element ? event.target.closest("[data-md-href]") : null;
    if (!(target instanceof HTMLElement)) return false;
    if (!view.state.readOnly && !event.metaKey && !event.ctrlKey) return false;
    const href = target.dataset.mdHref;
    if (!href) return false;
    event.preventDefault();
    openHref(view, href);
    return true;
  },
});

function openHref(view: EditorView, href: string): void {
  const host = view.state.facet(markdownEditorHost);
  if (!host) return;
  const target = resolveMarkdownTarget(href, host.documentPath);
  if (target) host.openTarget(target);
}

/** The live view: inline rendering, rendered blocks, and link opening. */
export const livePreview: Extension = [inlinePreview, blockPreviewField, linkClicks];

/** Toggle the task checkbox on the line at `position`; returns undefined when there is none. */
export function taskToggleChange(state: EditorState, position: number): ChangeSpec | undefined {
  const line = state.doc.lineAt(position);
  let change: ChangeSpec | undefined;
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (change) return false;
      if (node.name !== "TaskMarker") return undefined;
      const next = toggledTaskMarker(state.sliceDoc(node.from, node.to));
      if (next) change = { from: node.from, to: node.to, insert: next };
      return false;
    },
  });
  return change;
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly readOnly: boolean) {
    super();
  }

  override eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.readOnly === this.readOnly;
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("span");
    wrapper.className = "cm-md-task";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = this.checked;
    input.disabled = this.readOnly;
    input.setAttribute("aria-label", this.checked ? "Mark task as not done" : "Mark task as done");
    input.addEventListener("mousedown", (event) => event.preventDefault());
    input.addEventListener("click", (event) => {
      event.preventDefault();
      if (view.state.readOnly) return;
      const change = taskToggleChange(view.state, view.posAtDOM(wrapper));
      if (change) view.dispatch({ changes: change, userEvent: "input.toggle-task" });
    });
    wrapper.append(input);
    return wrapper;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

class BulletWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const bullet = document.createElement("span");
    bullet.className = "cm-md-bullet";
    bullet.setAttribute("aria-hidden", "true");
    return bullet;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const bulletWidget = new BulletWidget();

class RuleWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const rule = document.createElement("span");
    rule.className = "cm-md-hr-rule";
    rule.setAttribute("role", "separator");
    return rule;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const ruleWidget = new RuleWidget();

class MathWidget extends WidgetType {
  constructor(readonly expression: string, readonly display: boolean) {
    super();
  }

  override eq(other: MathWidget): boolean {
    return other.expression === this.expression && other.display === this.display;
  }

  override toDOM(): HTMLElement {
    const element = document.createElement(this.display ? "div" : "span");
    element.className = this.display ? "cm-md-math-display" : "cm-md-math-inline";
    element.setAttribute("role", "math");
    element.setAttribute("aria-label", this.expression);
    // KaTeX escapes the expression and runs with trust disabled.
    element.innerHTML = renderMath(this.expression, this.display);
    return element;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

class TableWidget extends WidgetType {
  constructor(readonly source: string) {
    super();
  }

  override eq(other: TableWidget): boolean {
    return other.source === this.source;
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-md-table";
    const scroller = document.createElement("div");
    scroller.className = "markdown-table";
    // Shared parsing escapes raw HTML and rejects unsafe link protocols. This widget
    // owns its scroller, so render the table itself without the chat scroller wrapper.
    scroller.innerHTML = renderToStaticMarkup(createElement(SafeMarkdown, {
      children: this.source,
      components: { table: ({ node: _node, ...props }) => createElement("table", props) },
    }));
    wrapper.append(scroller);
    for (const cell of wrapper.querySelectorAll("th, td")) {
      const code = [...cell.querySelectorAll("code")].reduce((total, element) => total + (element.textContent?.length ?? 0), 0);
      cell.setAttribute("data-wrap", markdownTableCellWrap((cell.textContent?.length ?? 0) - code));
    }
    for (const image of wrapper.querySelectorAll("img")) {
      image.replaceWith(document.createTextNode(image.alt));
    }
    for (const link of wrapper.querySelectorAll("a")) {
      const href = link.getAttribute("href");
      link.removeAttribute("href");
      if (href) {
        link.dataset.mdHref = href;
        link.className = "cm-md-link";
        link.title = `${href}\n${OPEN_HINT}`;
      }
    }
    wrapper.addEventListener("mousedown", (event) => {
      const link = event.target instanceof Element ? event.target.closest("[data-md-href]") : null;
      if (link instanceof HTMLElement && link.dataset.mdHref && (view.state.readOnly || event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        openHref(view, link.dataset.mdHref);
        return;
      }
      if (view.state.readOnly) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(wrapper) } });
      view.focus();
    });
    return wrapper;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

interface ImageLoad {
  readonly controller: AbortController;
  objectUrl?: string;
}

const imageLoads = new WeakMap<HTMLElement, ImageLoad>();

class ImageWidget extends WidgetType {
  constructor(readonly source: string, readonly alt: string) {
    super();
  }

  override eq(other: ImageWidget): boolean {
    return other.source === this.source && other.alt === this.alt;
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("span");
    wrapper.className = "cm-md-image";
    const host = view.state.facet(markdownEditorHost);
    const showImage = (source: string): void => {
      const image = document.createElement("img");
      image.alt = this.alt;
      image.src = source;
      image.referrerPolicy = "no-referrer";
      image.draggable = false;
      image.addEventListener("load", () => view.requestMeasure());
      wrapper.replaceChildren(image);
    };
    const showState = (text: string): void => {
      const label = document.createElement("span");
      label.className = "cm-md-image-state";
      label.textContent = text;
      wrapper.replaceChildren(label);
    };
    if (/^data:image\//iu.test(this.source)) {
      showImage(this.source);
      return wrapper;
    }
    const target = host ? resolveMarkdownTarget(this.source, host.documentPath) : undefined;
    if (!host || !target) {
      showState(this.alt || this.source);
      return wrapper;
    }
    if (target.kind === "external") {
      if (/^https?:/iu.test(target.url)) showImage(target.url);
      else showState(this.alt || this.source);
      return wrapper;
    }
    const load: ImageLoad = { controller: new AbortController() };
    imageLoads.set(wrapper, load);
    showState("Loading image…");
    void host.loadImage(target.path, load.controller.signal).then((blob) => {
      if (load.controller.signal.aborted) return;
      load.objectUrl = URL.createObjectURL(blob);
      showImage(load.objectUrl);
    }).catch(() => {
      if (load.controller.signal.aborted) return;
      showState(`Image not found: ${this.alt || this.source}`);
      view.requestMeasure();
    });
    return wrapper;
  }

  override destroy(dom: HTMLElement): void {
    const load = imageLoads.get(dom);
    if (!load) return;
    load.controller.abort();
    if (load.objectUrl) URL.revokeObjectURL(load.objectUrl);
    imageLoads.delete(dom);
  }

  override ignoreEvent(): boolean {
    return false;
  }
}
