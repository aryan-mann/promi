// @vitest-environment happy-dom
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import * as api from "@promi/client";
import type { CanvasTextFileContent, CoreConnection, RuntimeApp } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { coreConnectionKey } from "../app-state-query.js";
import { saveDraftsBeforeRefresh } from "../refresh-drafts.js";
import { CanvasActionsProvider } from "./actions.js";
import { DocumentCanvas } from "./DocumentCanvas.js";
import { MarkdownDocumentCanvas } from "./MarkdownDocumentCanvas.js";
import { TableDocumentCanvas } from "./TableDocumentCanvas.js";
import { fileContentOptions } from "./file-queries.js";
import type { TableAction, TableEditorState } from "./table-editor/table-model.js";

// Observe the input sent to the shared viewer without starting a sandbox session.
vi.mock("../components/RuntimeAppView.js", () => ({
  RuntimeAppView: ({ app, sessionId }: { app: RuntimeApp; sessionId: string }) =>
    createElement("output", { "data-session": sessionId }, JSON.stringify(app)),
}));

// Exercise the real table model and both views without the canvas drawing surface.
vi.mock("./table-editor/TableGrid.js", () => ({
  TableGrid: ({ state, dispatch }: { state: TableEditorState; dispatch: (action: TableAction) => void }) =>
    createElement("button", {
      "aria-label": "Edit cell",
      onClick: () => dispatch({ type: "set-cells", edits: [{ row: 1, column: 0, value: "grid" }] }),
    }, state.document.rows[1]?.cells[0]),
}));

const connection: CoreConnection = {
  httpOrigin: "http://127.0.0.1:34567", webSocketUrl: "ws://127.0.0.1:34567/pi",
  serverId: "00000000-0000-4000-8000-000000000001", token: "synthetic-document-test-fixture-only",
};
const canvas = { sessionId: "document-chat", open() {}, openPath() {}, replace() {} };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(coreConnectionKey, connection);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function file(name: string, content: string, revision = "base"): CanvasTextFileContent {
  return { kind: "text", name, path: `/workspace/${name}`, content, revision, size: content.length,
    editable: true, writable: true, truncated: false };
}

function render(children: ReactNode) {
  act(() => root.render(createElement(QueryClientProvider, { client },
    createElement(CanvasActionsProvider, { value: canvas, children }))));
}

function button(label: string) {
  const target = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!target) throw new Error(`Missing ${label}`);
  return target;
}

function click(label: string) {
  act(() => button(label).click());
}

function type(content: string) {
  const input = host.querySelector("textarea");
  if (!input) throw new Error("Missing text editor");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, content);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function table(current: CanvasTextFileContent) {
  render(createElement(TableDocumentCanvas, { file: current, kind: "csv" }));
}

it("previews a saved TSX file and its unsaved source without writing to disk", () => {
  const original = file("chart.tsx", "export default () => <p>Original</p>");
  const draft = "export default () => <p>Draft</p>";
  const write = vi.spyOn(api, "writeSessionFile");
  render(createElement(DocumentCanvas, { file: original }));
  const viewer = () => host.querySelector('[data-semantic-id="app-file-preview"] output');
  expect(viewer()?.getAttribute("data-session")).toBe(canvas.sessionId);
  expect(viewer()?.textContent).toBe(JSON.stringify({ type: "app", path: original.path }));
  click("Edit file");
  expect(host.querySelector("textarea")?.value).toBe(original.content);
  type(draft);
  click("Preview file");
  expect(viewer()?.textContent).toBe(JSON.stringify({ type: "jsx", source: draft }));
  click("Edit file");
  expect(host.querySelector("textarea")?.value).toBe(draft);
  expect(write).not.toHaveBeenCalled();
});

it("retains read-only JSX source without previewing a truncated app", () => {
  const original = file("chart.jsx", "export default () => <p>Partial");
  render(createElement(DocumentCanvas, { file: { ...original, editable: false, truncated: true } }));
  expect(host.querySelector('[data-semantic-id="document-preview-too-large"]')).not.toBeNull();
  expect(host.querySelector("output")).toBeNull();
  click("View source");
  expect(host.textContent).toContain(original.content);
  expect(host.querySelector("textarea")).toBeNull();
});

it("carries a conflicting text draft into the grid and only patches the new base after Keep my version", async () => {
  const original = file("people.csv", "name\nbase\n");
  const external = file(original.name, "name\nother\n", "outside");
  const patch = vi.spyOn(api, "patchSessionFile").mockResolvedValue({
    name: original.name, path: original.path, revision: "saved", size: 10, writable: true,
  });
  table(original);
  click("Show as text");
  type("name\nmine\n");
  table(external);
  expect(button("Save file").disabled).toBe(true);
  click("Show as table");
  expect(button("Edit cell").textContent).toBe("mine");
  expect(button("Save file").disabled).toBe(true);
  saveDraftsBeforeRefresh();
  expect(JSON.parse(sessionStorage.getItem("promi-canvas-table-drafts") ?? "[]")).toContainEqual([
    `${canvas.sessionId}\u0000${original.path}`,
    { baseRevision: "base", baseContent: original.content, content: "name\nmine\n" },
  ]);
  render(null);
  table(external);
  expect(button("Edit cell").textContent).toBe("mine");
  act(() => [...host.querySelectorAll("button")].find((node) => node.textContent === "Keep my version")?.click());
  expect(patch).not.toHaveBeenCalled();
  await act(async () => button("Save file").click());
  expect(patch).toHaveBeenCalledWith(connection, canvas.sessionId, {
    path: original.path, revision: "outside", edits: [{ start: 5, end: 10, text: "mine" }], length: 10,
  });
  expect(button("Save file").disabled).toBe(true);
  expect(button("Edit cell").textContent).toBe("mine");
});

it("restores undo when the mounted grid regains write access", () => {
  const original = file("access.csv", "name\nbase\n");
  table(original);
  click("Edit cell");
  table({ ...original, writable: false, editable: false });
  expect(button("Edit cell").textContent).toBe("base");
  table(original);
  expect(button("Edit cell").textContent).toBe("grid");
  click("Undo");
  expect(button("Edit cell").textContent).toBe("base");
});

it("keeps grid edits and undo through text mode, read-only access and an undoable discard", () => {
  const original = file("undo.csv", "name\nbase\n");
  table(original);
  click("Edit cell");
  click("Show as text");
  expect(host.querySelector("textarea")?.value).toBe("name\ngrid\n");
  table({ ...original, writable: false, editable: false });
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.querySelector('[aria-label="Save file"]')).toBeNull();
  render(null);
  table(original);
  click("Show as table");
  click("Undo");
  expect(button("Edit cell").textContent).toBe("base");
  click("Redo");
  click("Discard changes");
  expect(button("Edit cell").textContent).toBe("base");
  click("Undo");
  expect(button("Edit cell").textContent).toBe("grid");
  click("Discard changes");
});

it("rebases later cell edits after switching modes during a text save", async () => {
  const original = file("pending.csv", "name\nbase\n");
  const saved = file(original.name, "name\nsubmitted\n", "saved");
  let finishWrite = () => {};
  vi.spyOn(api, "writeSessionFile").mockImplementation(() =>
    new Promise((resolve) => { finishWrite = () => resolve(saved); }));
  table(original);
  click("Show as text");
  type(saved.content);
  await act(async () => button("Save file").click());
  click("Show as table");
  click("Edit cell");
  expect(button("Saving file").disabled).toBe(true);
  await act(async () => { finishWrite(); });
  expect(button("Save file").disabled).toBe(false);
  expect(button("Edit cell").textContent).toBe("grid");
  saveDraftsBeforeRefresh();
  expect(JSON.parse(sessionStorage.getItem("promi-canvas-table-drafts") ?? "[]")).toContainEqual([
    `${canvas.sessionId}\u0000${original.path}`,
    { baseRevision: "saved", baseContent: saved.content, content: "name\ngrid\n" },
  ]);
  click("Discard changes");
  expect(button("Edit cell").textContent).toBe("submitted");
});

it("blocks explicit refresh for a large draft even after closing the text view", () => {
  const original = file("large.csv", `name\n${"x".repeat(530_000)}\n`);
  table(original);
  click("Show as text");
  type(original.content + "extra\n");
  render(null);
  expect(saveDraftsBeforeRefresh).toThrow("large table");
  table(original);
  expect(host.querySelector("textarea")?.value).toBe(original.content + "extra\n");
  click("Discard changes");
  expect(saveDraftsBeforeRefresh).not.toThrow();
});

it("refuses a refresh when a closed draft's storage checkpoint failed", () => {
  const original = file("quota.csv", "name\nbase\n");
  table(original);
  click("Show as text");
  type("name\nmine\n");
  const storage = sessionStorage;
  vi.stubGlobal("sessionStorage", { setItem() { throw new Error("Quota"); } });
  render(null);
  expect(saveDraftsBeforeRefresh).toThrow("Quota");
  vi.stubGlobal("sessionStorage", storage);
  saveDraftsBeforeRefresh();
  table(original);
  expect(host.querySelector("textarea")?.value).toBe("name\nmine\n");
  click("Discard changes");
});

it("rejects late reads on both sides of a write and preserves newer typing across close and reopen", async () => {
  const original = file("notes.txt", "old");
  const saved = file(original.name, "submitted", "saved");
  const options = fileContentOptions(connection, canvas.sessionId, original.path);
  client.setQueryData(options.queryKey, original);
  const read = () => {
    const cancelled = vi.fn();
    let finish = () => {};
    const pending = client.fetchQuery({ ...options, staleTime: 0, queryFn: ({ signal }) => {
      signal.addEventListener("abort", cancelled);
      // Resolve even after cancellation, like a transport that delivered a stale result late.
      return new Promise<CanvasTextFileContent>((resolve) => { finish = () => resolve(original); });
    } }).catch(() => undefined);
    return { cancelled, resolve: () => { finish(); return pending; } };
  };
  let finishWrite = () => {};
  const write = vi.spyOn(api, "writeSessionFile").mockImplementationOnce(() =>
    new Promise((resolve) => { finishWrite = () => resolve(saved); })).mockResolvedValue(file(original.name, "old", "again"));
  render(createElement(DocumentCanvas, { file: original }));
  type("submitted");
  const before = read();
  await act(async () => button("Save file").click());
  expect(write).toHaveBeenCalledOnce();
  expect(before.cancelled).toHaveBeenCalledOnce();
  const during = read();
  type("old"); // Even reverting to the pre-save value is a *new* edit.
  render(null);
  await act(async () => { finishWrite(); });
  expect(during.cancelled).toHaveBeenCalledOnce();
  await Promise.all([before.resolve(), during.resolve()]);
  expect(client.getQueryData(options.queryKey)).toEqual(saved);
  render(createElement(DocumentCanvas, { file: saved }));
  expect(host.querySelector("textarea")?.value).toBe("old");
  await act(async () => button("Save file").click());
  expect(write).toHaveBeenLastCalledWith(connection, canvas.sessionId, {
    path: original.path, revision: "saved", content: "old",
  });
});

it("keeps a rejected save visible, invalidates its read, and follows disk after Load latest", async () => {
  const original = file("conflict.txt", "one");
  const options = fileContentOptions(connection, canvas.sessionId, original.path);
  const write = vi.spyOn(api, "writeSessionFile").mockRejectedValue(new Error("File changed"));
  render(createElement(DocumentCanvas, { file: original }));
  type("mine");
  await act(async () => button("Save file").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("File changed");
  expect(client.getQueryState(options.queryKey)?.isInvalidated).toBe(true);
  render(createElement(DocumentCanvas, { file: file(original.name, "two", "outside") }));
  expect(host.querySelector("textarea")?.value).toBe("mine");
  expect(button("Save file").disabled).toBe(true);
  act(() => [...host.querySelectorAll("button")].find((node) => node.textContent === "Load latest")?.click());
  expect(host.querySelector("textarea")?.value).toBe("two");
  expect(write).toHaveBeenCalledOnce();
});

it("recovers Markdown with its original revision and CRLF, then lets discard be undone", () => {
  const original = file("notes.md", "one\r\n");
  const editor = () => {
    const node = host.querySelector<HTMLElement>(".cm-content");
    const view = node && EditorView.findFromDOM(node);
    if (!view) throw new Error("Missing Markdown editor");
    return view;
  };
  render(createElement(MarkdownDocumentCanvas, { file: original }));
  act(() => editor().dispatch({ changes: { from: 0, insert: "my " } }));
  click("Show Markdown source");
  render(null);
  expect(JSON.parse(sessionStorage.getItem("promi-canvas-markdown-drafts") ?? "[]")).toContainEqual([
    `${canvas.sessionId}\u0000${original.path}`,
    { baseRevision: "base", baseContent: original.content, content: "my one\r\n" },
  ]);
  render(createElement(MarkdownDocumentCanvas, { file: file(original.name, "two\r\n", "outside") }));
  expect(button("Save file").disabled).toBe(true);
  click("Discard changes");
  expect(editor().state.doc.toString()).toBe("two\n");
  act(() => { undo(editor()); });
  expect(editor().state.doc.toString()).toBe("my one\n");
  expect(button("Save file").disabled).toBe(false);
  click("Discard changes");
});
