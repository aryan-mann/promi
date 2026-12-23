import type { CanvasTextFileContent } from "@promi/protocol";
import { Code, Eye } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "../components/ui/button.js";
import { CanvasFileName } from "./CanvasFileName.js";
import { DocumentActions, DocumentStatus, FileNotice } from "./DocumentCanvas.js";
import type { DocumentEdit } from "./document-drafts.js";
import { useDocumentSession } from "./document-session.js";
import { MarkdownEditor, type MarkdownEditorHandle } from "./markdown-editor/MarkdownEditor.js";
import { markdownLineEndings, type MarkdownLineEndings } from "./markdown-editor/markdown-text.js";
import { CanvasContentHead } from "./CanvasContentHead.js";

/** Undo history and cursor belong only to the exact in-memory draft they came from. */
const markdownSnapshots = new WeakMap<DocumentEdit, unknown>();
const MARKDOWN_MODE_STORAGE_KEY = "promi-canvas-markdown-mode";

interface EditorSeed {
  readonly key: number;
  readonly content: string;
  readonly snapshot: unknown;
  readonly lineEndings: MarkdownLineEndings;
}

/**
 * Markdown files open in one live editor: formatting renders in place, the line being edited shows
 * its Markdown, and saving writes exactly the text in the editor. Chat-only markup such as
 * `<promi:...>` cards stays ordinary text here.
 */
export function MarkdownDocumentCanvas({
  file: initial,
  queryPath,
  headerAction,
}: {
  file: CanvasTextFileContent;
  queryPath?: string;
  headerAction?: ReactNode;
}) {
  const session = useDocumentSession(initial, "markdown", queryPath);
  const { file, content, editable, edit } = session;
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const [seed, setSeed] = useState<EditorSeed>(() => ({
    key: 0,
    content,
    snapshot: edit ? markdownSnapshots.get(edit) : undefined,
    lineEndings: markdownLineEndings(content),
  }));
  const [live, setLive] = useState(readStoredLiveMode);
  const editorText = useRef(content);
  const undoable = useRef(false);

  // Only external replacements need to cross back into CodeMirror. Never reserialize the
  // editor or change its line separator on a keystroke.
  useLayoutEffect(() => {
    if (editorText.current === content) return;
    editorText.current = content;
    const lineEndings = markdownLineEndings(content);
    if (lineEndings === seed.lineEndings && editorRef.current) {
      editorRef.current.replaceContent(content, { undoable: undoable.current });
    } else {
      setSeed({ key: seed.key + 1, content, snapshot: undefined, lineEndings });
    }
    undoable.current = false;
  }, [content, seed]);

  const discard = (): void => {
    undoable.current = true;
    session.discard();
  };

  const toggleLive = (): void => {
    const next = !live;
    setLive(next);
    writeStoredLiveMode(next);
  };

  return (
    <section className="canvas-file" data-semantic-id="markdown-file">
      <CanvasContentHead className="canvas-file-head" title={<CanvasFileName name={file.name} path={file.path} />}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={live ? "Show Markdown source" : "Show formatted"}
          title={live ? "Show Markdown source" : "Show formatted"}
          aria-pressed={!live}
          onClick={toggleLive}
        >
          {live ? <Code aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </Button>
        <DocumentActions session={session} discard={discard} />
        {headerAction}
      </CanvasContentHead>
      <FileNotice file={file} />
      <DocumentStatus session={session} kind="markdown" discard={discard} />
      <MarkdownEditor
        key={seed.key}
        ref={editorRef}
        initialContent={seed.content}
        initialSnapshot={seed.snapshot}
        lineEndings={seed.lineEndings}
        documentPath={file.path}
        editable={editable}
        live={live}
        label={editable ? `Edit ${file.name}` : file.name}
        onChange={(next) => {
          editorText.current = next;
          session.change(next);
        }}
        onSave={session.saveDraft}
        onDispose={(text, snapshot) => {
          if (edit && edit.content === text) markdownSnapshots.set(edit, snapshot);
        }}
      />
    </section>
  );
}

function readStoredLiveMode(): boolean {
  try {
    return localStorage.getItem(MARKDOWN_MODE_STORAGE_KEY) !== "source";
  } catch {
    return true;
  }
}

function writeStoredLiveMode(live: boolean): void {
  try {
    localStorage.setItem(MARKDOWN_MODE_STORAGE_KEY, live ? "live" : "source");
  } catch {
    // Storage can be disabled without preventing the view from changing for this tab.
  }
}
