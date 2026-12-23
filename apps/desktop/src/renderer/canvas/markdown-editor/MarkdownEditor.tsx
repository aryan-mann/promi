import { fetchSessionImage } from "@promi/client";
import { Compartment, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";

import { useCoreConnection } from "../../app-state-query.js";
import { useCanvas } from "../actions.js";
import { minimalChange, type MarkdownLinkTarget, type MarkdownLineEndings } from "./markdown-text.js";
import {
  createMarkdownEditorState,
  editableExtensions,
  liveExtensions,
  markdownEditorSnapshot,
  serializeMarkdownDocument,
  type MarkdownEditorCompartments,
  type MarkdownEditorConfig,
} from "./markdown-editor.js";

export interface MarkdownEditorHandle {
  /** Replace the text after a reload or discard while keeping the cursor near the same place. */
  replaceContent(content: string, options: { readonly undoable: boolean }): void;
}

export interface MarkdownEditorProps {
  readonly ref?: Ref<MarkdownEditorHandle>;
  readonly initialContent: string;
  readonly initialSnapshot?: unknown;
  /** Fixed for the life of the editor; remount it when a reload changes line endings. */
  readonly lineEndings: MarkdownLineEndings;
  readonly documentPath: string;
  readonly editable: boolean;
  readonly live: boolean;
  readonly label: string;
  readonly onChange: (content: string) => void;
  readonly onSave: () => void;
  readonly onDispose: (content: string, snapshot: unknown) => void;
}

/** One CodeMirror surface that renders Markdown in place and edits the exact file text. */
export function MarkdownEditor({
  ref,
  initialContent,
  initialSnapshot,
  lineEndings,
  documentPath,
  editable,
  live,
  label,
  onChange,
  onSave,
  onDispose,
}: MarkdownEditorProps) {
  const connection = useCoreConnection();
  const canvas = useCanvas();
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | undefined>(undefined);
  const [compartments] = useState<MarkdownEditorCompartments>(() => ({
    editable: new Compartment(),
    live: new Compartment(),
  }));

  const changed = useEffectEvent(onChange);
  const save = useEffectEvent(onSave);
  const dispose = useEffectEvent(onDispose);
  const loadImage = useEffectEvent((path: string, signal: AbortSignal): Promise<Blob> => {
    if (!connection) return Promise.reject(new Error("Unable to connect"));
    return fetchSessionImage(connection, canvas.sessionId, path, signal);
  });
  const openTarget = useEffectEvent((target: MarkdownLinkTarget): void => {
    if (target.kind === "local") canvas.openPath(target.path, "canvas");
    else window.open(target.url, "_blank", "noopener,noreferrer");
  });
  const initial = useRef({ content: initialContent, snapshot: initialSnapshot, editable, live, label });

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;
    const { content, snapshot, editable: startEditable, live: startLive, label: startLabel } = initial.current;
    const config: MarkdownEditorConfig = {
      lineEndings,
      editable: startEditable,
      live: startLive,
      label: startLabel,
      host: {
        documentPath,
        loadImage: (path, signal) => loadImage(path, signal),
        openTarget: (target) => openTarget(target),
      },
      onSave: () => save(),
      onChange: (next) => changed(next),
      coarsePointer: typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches,
    };
    const view = new EditorView({
      state: createMarkdownEditorState(content, config, compartments, snapshot),
      parent,
    });
    viewRef.current = view;
    return () => {
      const text = serializeMarkdownDocument(view.state, lineEndings);
      const snapshot = markdownEditorSnapshot(view.state);
      dispose(text, snapshot);
      initial.current = { ...initial.current, content: text, snapshot };
      viewRef.current = undefined;
      view.destroy();
    };
  }, [compartments, documentPath, lineEndings]);

  useEffect(() => {
    initial.current = { ...initial.current, editable, label };
    viewRef.current?.dispatch({
      effects: compartments.editable.reconfigure(editableExtensions(editable, label)),
    });
  }, [compartments, editable, label]);

  useEffect(() => {
    initial.current = { ...initial.current, live };
    viewRef.current?.dispatch({ effects: compartments.live.reconfigure(liveExtensions(live)) });
  }, [compartments, live]);

  useImperativeHandle(ref, () => ({
    replaceContent: (next, options) => {
      const view = viewRef.current;
      if (!view) {
        initial.current = { ...initial.current, content: next, snapshot: undefined };
        return;
      }
      const current = view.state.doc.toString();
      const target = lineEndings === "crlf" ? next.replaceAll("\r\n", "\n") : next;
      const change = minimalChange(current, target);
      if (!change) return;
      view.dispatch({
        changes: change,
        annotations: options.undoable
          ? [Transaction.userEvent.of("input.replace")]
          : [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
      });
    },
  }), [lineEndings]);

  return (
    <div
      ref={containerRef}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      data-semantic-id="markdown-file-editor"
    />
  );
}
