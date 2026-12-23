import { writeSessionFile } from "@promi/client";
import { EMPTY_CANVAS_FILE_REVISION, MAX_CANVAS_FILE_EDIT_BYTES, type CanvasFileContent } from "@promi/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileQuestion, FileText, PanelsTopLeft, RefreshCw } from "lucide-react";
import { Activity, lazy, Suspense, useEffect, useRef, useState } from "react";

import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { DropdownMenuItem } from "../components/ui/dropdown-menu.js";
import { Button } from "../components/ui/button.js";
import { useCanvas } from "./actions.js";
import { CanvasFileDownload } from "./CanvasFileDownload.js";
import { DocumentCanvas } from "./DocumentCanvas.js";
import { documentPreviewKind } from "./document-preview.js";
import { fileContentOptions } from "./file-queries.js";
import { ImageCanvas } from "./ImageCanvas.js";
import { PdfCanvas } from "./PdfCanvas.js";
import { fileViewersFor, pluginContributionsOptions } from "./plugin-contributions.js";
import { PluginFileViewer } from "./PluginFileViewer.js";
import { delimitedKind } from "./table-editor/table-files.js";
import type { CanvasConfig } from "./types.js";
import { homePath } from "../display-path.js";
import { CanvasContentHead } from "./CanvasContentHead.js";

// The Markdown editor is loaded the first time a Markdown file opens, keeping it out of startup.
const MarkdownDocumentCanvas = lazy(() =>
  import("./MarkdownDocumentCanvas.js").then((module) => ({ default: module.MarkdownDocumentCanvas })),
);
// The table editor and its grid load the first time a CSV or TSV file opens.
const TableDocumentCanvas = lazy(() =>
  import("./TableDocumentCanvas.js").then((module) => ({ default: module.TableDocumentCanvas })),
);

export function FileCanvas({ config, visible = true, createIfMissing = false }: {
  config: CanvasConfig<"file">;
  visible?: boolean;
  /** Create the file, empty, the first time it is opened and found missing (the todo list). */
  createIfMissing?: boolean;
}) {
  return <FileCanvasView key={config.path} config={config} visible={visible} createIfMissing={createIfMissing} />;
}

function FileCanvasView({ config, visible, createIfMissing }: { config: CanvasConfig<"file">; visible: boolean; createIfMissing: boolean }) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const queryClient = useQueryClient();
  const options = fileContentOptions(connection, sessionId, config.path);
  const markdown = documentPreviewKind(config.path) === "markdown";
  const table = delimitedKind(config.path);
  const followsChanges = markdown || table !== undefined;
  // Open Markdown and table files follow edits made elsewhere, such as an agent updating todo.md.
  // Each check re-reads the whole file, so only small files follow outside changes; a larger table
  // still learns of them when it saves, through the revision check, or from Refresh.
  const follows = (data: CanvasFileContent | undefined): boolean =>
    followsChanges && data?.kind === "text" && data.size <= FOLLOW_CHANGES_MAX_BYTES;
  const file = useQuery({
    ...options,
    enabled: visible,
    refetchInterval: (query) => (visible && follows(query.state.data) ? MARKDOWN_REFRESH_MS : false),
    refetchOnWindowFocus: (query) => visible && follows(query.state.data),
  });
  const { refetch } = file;
  const connected = connection !== undefined;
  useEffect(() => {
    // Local files do not publish resource invalidations. Keep cached data on screen, but check
    // once when the view becomes visible; share the request if it is already fetching.
    if (visible && connected) void refetch({ cancelRefetch: false });
  }, [visible, connected, refetch]);
  const missing = file.error !== null && isMissingFileError(file.error);
  const created = useRef(false);
  useEffect(() => {
    if (!createIfMissing || !missing || !connection || created.current) return;
    created.current = true;
    void writeSessionFile(connection, sessionId, { path: config.path, content: "", revision: EMPTY_CANVAS_FILE_REVISION })
      .catch(() => undefined)
      .finally(() => void queryClient.invalidateQueries({ queryKey: options.queryKey }));
  }, [createIfMissing, missing, connection, sessionId, config.path, queryClient, options.queryKey]);
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  const contributions = useQuery(pluginContributionsOptions(connection, settingsRevision));
  const viewer = fileViewersFor(contributions.data ?? [], config.path)[0];
  const [asText, setAsText] = useState(false);

  const headerActions = <CanvasFileDownload name={fileName(config.path)} path={config.path} />;
  const showViewer = viewer !== undefined && !asText;
  const toggleViewer = () => setAsText((current) => !current);
  const viewerLabel = showViewer ? "Open as text" : `Open with ${viewer?.title}`;
  const viewerToggle = viewer ? (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={viewerLabel}
      title={showViewer ? "Open as text" : `Open with ${viewer.title} (${viewer.plugin})`}
      onClick={toggleViewer}
    >
      {showViewer ? <FileText aria-hidden="true" /> : <PanelsTopLeft aria-hidden="true" />}
    </Button>
  ) : null;

  return (
    <div className="canvas-file-frame">
      {file.data?.kind === "text" && viewer && showViewer ? (
        <PluginFileViewer
          contribution={viewer}
          file={file.data}
          headerAction={<>{viewerToggle}{headerActions}</>}
        />
      ) : <Activity mode={visible ? "visible" : "hidden"}>{file.data?.kind === "text" && markdown ? (
        <Suspense fallback={<p className="canvas-file-state">Loading file…</p>}>
          <MarkdownDocumentCanvas
            key={file.data.path}
            queryPath={config.path}
            file={file.data}
            headerAction={<>{viewerToggle}{headerActions}</>}
          />
        </Suspense>
      ) : file.data?.kind === "text" && table ? (
        <Suspense fallback={<p className="canvas-file-state">Loading file…</p>}>
          <TableDocumentCanvas
            key={file.data.path}
            queryPath={config.path}
            file={file.data}
            kind={table}
            headerAction={<>{viewerToggle}{headerActions}</>}
          />
        </Suspense>
      ) : file.data?.kind === "text" ? (
        <DocumentCanvas
          key={file.data.path}
          queryPath={config.path}
          file={file.data}
          toolbar={{ viewer: viewer ? (
            <DropdownMenuItem onClick={toggleViewer}>
              {showViewer ? <FileText aria-hidden="true" /> : <PanelsTopLeft aria-hidden="true" />} {viewerLabel}
            </DropdownMenuItem>
          ) : null }}
        />
      ) : file.data?.kind === "image" ? (
        <ImageCanvas
          key={file.data.revision}
          file={file.data}
          headerAction={headerActions}
        />
      ) : file.data?.kind === "pdf" ? (
        <PdfCanvas
          key={file.data.revision}
          file={file.data}
          headerAction={headerActions}
        />
      ) : (
        <section className="canvas-file">
          <CanvasContentHead className="canvas-file-head" title={(
              <div>
                <strong>{fileName(config.path)}</strong>
                <span title={config.path}>{homePath(config.path)}</span>
              </div>
            )}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Refresh file"
              title="Refresh file"
              disabled={!connection || file.isFetching}
              onClick={() => void queryClient.invalidateQueries({ queryKey: options.queryKey })}
            >
              <RefreshCw className={file.isFetching ? "spin" : undefined} />
            </Button>
            {headerActions}
          </CanvasContentHead>
          {file.isPending ? <p className="canvas-file-state">Loading file…</p> : null}
          {file.error ? (
            isUnsupportedPreviewError(file.error) ? (
              <div className="canvas-unsupported-preview" data-semantic-id="unsupported-file-preview">
                <FileQuestion aria-hidden="true" />
                <strong>Unsupported Preview</strong>
              </div>
            ) : isMissingFileError(file.error) ? (
              <div className="canvas-friendly-empty" data-semantic-id="missing-file">
                <FileQuestion aria-hidden="true" />
                <strong>{fileName(config.path) === "todo.md" ? "No todo list yet" : "This file doesn't exist yet"}</strong>
                <p>{fileName(config.path) === "todo.md" ? "Ask Promi to add a task and it will show up here." : "It may have been moved or deleted. Refresh once it's back."}</p>
              </div>
            ) : (
              <p className="canvas-file-state error">{errorMessage(file.error)}</p>
            )
          ) : null}
        </section>
      )}</Activity>}
    </div>
  );
}

const MARKDOWN_REFRESH_MS = 4_000;
const FOLLOW_CHANGES_MAX_BYTES = MAX_CANVAS_FILE_EDIT_BYTES;

function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) || path;
}

function isUnsupportedPreviewError(error: unknown): boolean {
  return error instanceof Error && (
    error.message === "File is not a text file"
    || error.message === "File is not valid UTF-8 text"
  );
}

/** A missing file is a normal state (no todo list yet), not an error to show raw. */
function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && /ENOENT|no such file/i.test(error.message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unable to load file";
}
