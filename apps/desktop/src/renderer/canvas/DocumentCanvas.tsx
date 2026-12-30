import { ViewerHeaderSlot } from "./ViewerHeader.js";
import { HtmlPicker } from "../picking/HtmlPicker.js";
import { withPickBridge } from "../picking/html-bridge.js";
import { createHtmlPreview } from "@promi/client";
import {
  MAX_CANVAS_FILE_PREVIEW_BYTES,
  canvasFileLimits,
  runtimeAppSchema,
  type CanvasTextFileContent,
} from "@promi/protocol";
import { skipToken, useQuery } from "@tanstack/react-query";
import {
  Eye,
  FileCode,
  Pencil,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  RotateCcw,
  Save,
} from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { RuntimeAppView } from "../components/RuntimeAppView.js";
import { Button } from "../components/ui/button.js";
import { Textarea } from "../components/ui/textarea.js";
import { useCanvas } from "./actions.js";
import { DesignPreview } from "./DesignPreview.js";
import { CanvasCode } from "./CanvasCode.js";
import { CanvasFileName } from "./CanvasFileName.js";
import {
  HTML_PREVIEW_SANDBOX,
  documentPreviewKind,
  documentViewStorageKey,
  initialDocumentView,
  type DocumentPreviewKind,
  type DocumentView,
} from "./document-preview.js";
import { useDocumentSession, type DocumentSession } from "./document-session.js";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/ui/dropdown-menu.js";
import { CanvasFileDownload } from "./CanvasFileDownload.js";
import { CanvasDocumentToolbar, CanvasUnsavedDot } from "./CanvasDocumentToolbar.js";
import { CanvasContentHead } from "./CanvasContentHead.js";

export { documentDraftKey } from "./document-drafts.js";

interface TextViewProps {
  headerAction?: ReactNode;
  toolbar?: { viewer: ReactNode };
  notice?: ReactNode;
}

export function DocumentCanvas({ file, queryPath, ...props }: TextViewProps & {
  file: CanvasTextFileContent;
  queryPath?: string;
}) {
  const session = useDocumentSession(file, "text", queryPath);
  return <TextDocumentView session={session} {...props} />;
}

export function TextDocumentView({ session, headerAction, toolbar, notice, preview }: TextViewProps & {
  session: DocumentSession;
  /** A bounded, read-only excerpt of a large table, never the basis for a save. */
  preview?: string;
}) {
  const { file, content, saving, connected, refreshing, refresh, discard, saveDraft, conflicted } = session;
  const editable = session.editable && preview === undefined;
  const dirty = editable && session.dirty;
  const detected = documentPreviewKind(file.path);
  // Packaged Electron loads file://, which cannot host the same-origin HTTP
  // runner. Keep source editing available; never fall back to the JSX runtime.
  const sourceOnly = detected === "design" && typeof location !== "undefined" && location.protocol === "file:";
  const previewKind = detected === "markdown" || sourceOnly || preview !== undefined ? undefined : detected;
  const [actionSlot, setActionSlot] = useState<HTMLSpanElement | null>(null);
  const [view, setView] = useState<DocumentView>(() => readStoredDocumentView(previewKind, editable));
  const editorKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key.toLowerCase() !== "s" || (!event.metaKey && !event.ctrlKey)) return;
    event.preventDefault();
    saveDraft();
  };
  const selectView = (next: DocumentView): void => {
    setView(next);
    if (previewKind) writeStoredDocumentView(previewKind, next);
  };

  const sourceLabel = editable ? "Edit file" : "View source";
  const SourceIcon = editable ? Pencil : FileCode;
  const mode = !editable || (previewKind && previewKind !== "design" && view === "preview") ? "View" : "Edit";
  const title = <>{toolbar ? <span className="canvas-document-mode">{mode}</span> : null}<CanvasFileName name={file.name} path={file.path} />{toolbar && dirty ? <CanvasUnsavedDot /> : null}</>;

  return (
    <section className="canvas-file" onKeyDown={previewKind === "design" && view === "preview" ? editorKeyDown : undefined}>
      <CanvasContentHead className="canvas-file-head" title={title}>
        {view === "preview" && (previewKind === "html" || previewKind === "design") &&
          <span className={previewKind === "html" ? "html-pick-slot" : "contents"} ref={setActionSlot} />}
        {toolbar ? <CanvasDocumentToolbar mode={mode} dirty={dirty}>
          {previewKind ? <DropdownMenuItem onClick={() => selectView(view === "preview" ? "edit" : "preview")}>
            {view === "preview" ? <SourceIcon aria-hidden="true" /> : <Eye aria-hidden="true" />}
            {view === "preview" ? sourceLabel : "Return to preview"}
          </DropdownMenuItem> : null}
          {editable ? <>
            <DropdownMenuItem disabled={!dirty || conflicted || saving} onClick={saveDraft}>
              <Save aria-hidden="true" /> Save changes
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!dirty || saving} onClick={discard}>
              <RotateCcw aria-hidden="true" /> Discard changes
            </DropdownMenuItem>
          </> : null}
          {editable || previewKind ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem disabled={!connected || saving || refreshing} onClick={refresh}>
            <RefreshCw aria-hidden="true" /> Refresh file
          </DropdownMenuItem>
          <CanvasFileDownload name={file.name} path={file.path} presentation="menu" />
          {toolbar.viewer}
        </CanvasDocumentToolbar> : <>
          {previewKind ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={view === "preview" ? sourceLabel : "Preview file"}
              title={view === "preview" ? sourceLabel : "Preview"}
              aria-pressed={view === "edit"}
              onClick={() => selectView(view === "preview" ? "edit" : "preview")}
            >
              {view === "preview" ? <SourceIcon aria-hidden="true" /> : <Eye aria-hidden="true" />}
            </Button>
          ) : null}
          <DocumentActions session={session} editable={editable} blockDirtyRefresh />
          {headerAction}
        </>}
      </CanvasContentHead>
      {notice ?? <FileNotice file={file} />}
      {sourceOnly && <p className="canvas-file-notice">Use Promi’s browser view to edit the design visually.</p>}
      {editable ? <DocumentStatus session={session} kind="text" /> : null}
      {view === "preview" && previewKind ? (
        <ViewerHeaderSlot value={actionSlot}>
          <DocumentPreview key={previewKind === "design" ? session.key : session.edit?.baseRevision ?? file.revision}
            kind={previewKind} file={file} content={content} onChange={editable ? session.change : undefined} />
        </ViewerHeaderSlot>
      ) : editable ? (
        <Textarea
          className="canvas-file-editor"
          aria-label={`Edit ${file.name}`}
          value={content}
          wrap="soft"
          spellCheck={!previewKind}
          onChange={(event) => session.change(event.target.value)}
          onKeyDown={editorKeyDown}
        />
      ) : (
        <CanvasCode content={preview ?? file.content} name={file.name} />
      )}
    </section>
  );
}

export function DocumentActions({ session, editable = session.editable, discard = session.discard, blockDirtyRefresh }: {
  session: DocumentSession;
  editable?: boolean;
  discard?: () => void;
  blockDirtyRefresh?: boolean;
}) {
  const { dirty, saving, conflicted, saveDraft, connected, refreshing, refresh } = session;
  const blocked = blockDirtyRefresh && editable && dirty && !conflicted;
  return <>
    {editable ? <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={saving ? "Saving file" : "Save file"}
        title={saving ? "Saving…" : conflicted ? "Choose a version first" : dirty ? "Save" : "No changes to save"}
        disabled={!dirty || conflicted || saving}
        onClick={saveDraft}
      >
        {saving ? <LoaderCircle className="spin" aria-hidden="true" /> : <Save aria-hidden="true" />}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Discard changes"
        title="Discard changes"
        disabled={!dirty || saving}
        onClick={discard}
      >
        <RotateCcw aria-hidden="true" />
      </Button>
    </> : (
      <span className="canvas-file-read-only" title="Read only" aria-label="Read only">
        <LockKeyhole aria-hidden="true" />
      </span>
    )}
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Refresh file"
      title={blocked ? "Discard changes before refreshing" : "Refresh"}
      disabled={!connected || blocked || saving || refreshing}
      onClick={refresh}
    >
      <RefreshCw className={refreshing ? "spin" : undefined} aria-hidden="true" />
    </Button>
  </>;
}

export function DocumentStatus({ session, kind, discard = session.discard }: {
  session: DocumentSession;
  kind: "text" | "markdown" | "table";
  discard?: () => void;
}) {
  if (session.conflicted) {
    return (
      <div className="canvas-file-notice flex flex-wrap items-center gap-2" role="alert" data-semantic-id={`${kind}-file-conflict`}>
        <span className="min-w-0 flex-1">{kind === "text"
          ? "This file changed on disk. Your unsaved edits are still here."
          : "This file changed somewhere else while you were editing."}</span>
        <Button type="button" variant="outline" size="xs" disabled={session.saving} onClick={discard}>
          Load latest
        </Button>
        <Button type="button" variant="outline" size="xs" disabled={session.saving} onClick={session.keepMine}>
          Keep my version
        </Button>
      </div>
    );
  }
  return session.error ? <p className="canvas-file-save-error" role="alert">{session.error}</p> : null;
}

/** Render a page or image, or explain why a file cut off at the preview bound cannot be shown. */
export function DocumentPreview({
  kind,
  file,
  content,
  onChange,
}: {
  onChange?(source: string): void;
  kind: Exclude<DocumentPreviewKind, "markdown">;
  file: CanvasTextFileContent;
  /** The current draft, which may differ from the saved file content. */
  content: string;
}) {
  if (file.truncated) {
    // A cut-off page or image renders broken, often without any visible error, so never show one.
    return (
      <p className="canvas-file-state error" role="alert" data-semantic-id="document-preview-too-large">
        {file.name} is {formatBytes(file.size)}, over the {formatBytes(MAX_CANVAS_FILE_PREVIEW_BYTES)} preview
        limit, so it cannot be shown here. Open it in a browser or another app instead.
      </p>
    );
  }
  if (kind === "design") {
    if (content.length > 32_768) return <p className="canvas-file-state error" role="alert">Shorten the source to 32,768 characters or fewer to preview this design.</p>;
    return <DesignPreview key={onChange ? "writable" : file.revision} path={file.path} revision={file.revision}
      dirty={content !== file.content} source={content} onChange={onChange} />;
  }
  if (kind === "app") return <AppDocumentPreview file={file} content={content} />;
  if (kind === "html") return <HtmlDocumentPreview content={content} name={file.name} path={file.path} />;
  return <SvgDocumentPreview content={content} name={file.name} />;
}

function AppDocumentPreview({ file, content }: { file: CanvasTextFileContent; content: string }) {
  const { sessionId } = useCanvas();
  // Saved files use the host's path resolution. Preview a draft as source so switching
  // views neither writes the file nor silently shows an older version from disk.
  const draft = content !== file.content;
  const app = useMemo(() => runtimeAppSchema.safeParse(draft
    ? { type: "jsx", source: content }
    : { type: "app", path: file.path }), [draft, content, file.path]);
  if (!app.success) {
    return <p className="canvas-file-state error" role="alert">
      {draft ? "The draft is empty or too large to preview. Return to the source to edit it." : "This file cannot be previewed. View its source instead."}
    </p>;
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-semantic-id="app-file-preview">
      <RuntimeAppView app={app.data} sessionId={sessionId} />
    </div>
  );
}

function SvgDocumentPreview({ content, name }: { content: string; name: string }) {
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`;
  return (
    <div className="canvas-svg-preview" data-semantic-id="svg-file-preview">
      <img src={source} alt={name} draggable={false} />
    </div>
  );
}

function HtmlDocumentPreview({ content, name, path }: { content: string; name: string; path: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const html = useMemo(() => withPickBridge(content), [content]);
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const [requestId] = useState(() => crypto.randomUUID());
  const preview = useQuery({
    queryKey: [
      "core",
      connection?.httpOrigin ?? "pending",
      "session",
      sessionId,
      "html-preview",
      requestId,
    ] as const,
    queryFn: connection
      ? ({ signal }) => createHtmlPreview(connection, sessionId, html, signal)
      : skipToken,
    retry: false,
    staleTime: Infinity,
  });

  return (
    <div className="canvas-html-preview">
      {preview.data ? (
        <iframe
          ref={frame}
          title={`Preview of ${name}`}
          sandbox={HTML_PREVIEW_SANDBOX}
          referrerPolicy="no-referrer"
          src={preview.data}
        />
      ) : (
        <p className={preview.error ? "canvas-file-state error" : "canvas-file-state"}>
          {preview.error ? preview.error.message : "Preparing preview…"}
        </p>
      )}
      {preview.data && html !== content && <HtmlPicker key={preview.data} frame={frame} source={path} sessionId={sessionId} />}
    </div>
  );
}

/** Explain why a text file is cut off or read only because of its size; nothing otherwise. */
export function FileNotice({ file }: { file: CanvasTextFileContent }) {
  if (file.truncated) {
    return (
      <p className="canvas-file-notice">
        Showing the first {formatBytes(canvasFileLimits(file.path).readBytes)} of {formatBytes(file.size)}. Large
        files cannot be edited.
      </p>
    );
  }
  if (file.writable && !file.editable) {
    return (
      <p className="canvas-file-notice">
        Files over {formatBytes(canvasFileLimits(file.path).editBytes)} open read only.
      </p>
    );
  }
  return null;
}

function readStoredDocumentView(
  kind: DocumentPreviewKind | undefined,
  editable: boolean,
): DocumentView {
  if (!kind) return "edit";
  try {
    return initialDocumentView(kind, editable, localStorage.getItem(documentViewStorageKey(kind)));
  } catch {
    return initialDocumentView(kind, editable);
  }
}

function writeStoredDocumentView(kind: DocumentPreviewKind, view: DocumentView): void {
  try {
    localStorage.setItem(documentViewStorageKey(kind), view);
  } catch {
    // Storage can be disabled without preventing the view from changing for this tab.
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
