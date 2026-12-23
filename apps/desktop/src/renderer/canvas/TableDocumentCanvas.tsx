import { patchSessionFile } from "@promi/client";
import { MAX_CANVAS_FILE_EDIT_BYTES, type CanvasTextFileContent } from "@promi/protocol";
import type { GridSelection } from "@glideapps/glide-data-grid";
import { FileText, Table2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "../components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog.js";
import { Input } from "../components/ui/input.js";
import { CanvasFileName } from "./CanvasFileName.js";
import { DocumentActions, DocumentStatus, FileNotice, formatBytes, TextDocumentView } from "./DocumentCanvas.js";
import type { DocumentEdit } from "./document-drafts.js";
import { useDocumentSession, type DocumentSession, type DocumentWriter } from "./document-session.js";
import { parseDelimited, serializeDelimited } from "./table-editor/delimited-text.js";
import { EMPTY_SELECTION, tableCommand, type TableCommand } from "./table-editor/table-commands.js";
import { TableGrid, type GridMenuTarget } from "./table-editor/TableGrid.js";
import {
  createTableEditorState,
  looksLikeHeader,
  tableReducer,
  type TableAction,
  type TableEditorState,
} from "./table-editor/table-model.js";
import { textEdits } from "./table-editor/text-edits.js";
import type { DelimitedKind } from "./table-editor/table-files.js";
import { columnNames, selectedColumn, TableContextMenu, TableToolbar, type TableCommands } from "./table-editor/TableToolbar.js";
import { CanvasContentHead } from "./CanvasContentHead.js";

// Only changed ranges travel; the response omits the text already held by the session.
const patchTable: DocumentWriter = async (connection, sessionId, file, edit) => {
  const saved = await patchSessionFile(connection, sessionId, {
    path: file.path,
    revision: edit.baseRevision,
    edits: textEdits(edit.baseContent, edit.content),
    length: edit.content.length,
  });
  return { ...file, ...saved, content: edit.content, truncated: false };
};

/**
 * Larger tables show only their start as text, read only: a text box or highlighted view of many
 * megabytes freezes the page. Their edits happen in the table.
 */
const TEXT_VIEW_MAX_BYTES = MAX_CANVAS_FILE_EDIT_BYTES;
/** Undo history, sort and filter for unsaved drafts, kept only in memory. */
const tableSnapshots = new WeakMap<DocumentEdit, TableEditorState>();
/** Whether each file's first row names its columns, once the user has chosen. */
const headerChoices = new Map<string, boolean>();

const TABLE_MODE_STORAGE_KEY = "promi-canvas-table-mode";

type TableMode = "table" | "text";

/**
 * CSV and TSV files open as an editable table, with a switch to their plain text. Unsaved changes
 * carry across the switch, and saving writes the table back in the file's own format.
 */
export function TableDocumentCanvas({
  file: initial,
  queryPath,
  kind,
  headerAction,
}: {
  file: CanvasTextFileContent;
  queryPath?: string;
  kind: DelimitedKind;
  headerAction?: ReactNode;
}) {
  const [mode, setMode] = useState<TableMode>(readStoredMode);
  const session = useDocumentSession(initial, "table", queryPath, mode === "table" ? patchTable : undefined);
  const { file } = session;
  const selectMode = (next: TableMode): void => {
    setMode(next);
    writeStoredMode(next);
  };

  // A file cut off at the read limit would save as a shorter file, so it only shows as text.
  if (mode === "text" || file.truncated) {
    const large = file.truncated || file.size > TEXT_VIEW_MAX_BYTES;
    return (
      <TextDocumentView
        session={session}
        preview={large ? textStart(file) : undefined}
        notice={large ? <LargeTextNotice file={file} /> : undefined}
        headerAction={
          <>
            {file.truncated ? null : (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Show as table"
                title="Show as table"
                onClick={() => selectMode("table")}
              >
                <Table2 aria-hidden="true" />
              </Button>
            )}
            {headerAction}
          </>
        }
      />
    );
  }
  return (
    <TableEditor session={session} kind={kind} headerAction={headerAction} onShowText={() => selectMode("text")} />
  );
}

function TableEditor({
  session,
  kind,
  headerAction,
  onShowText,
}: {
  session: DocumentSession;
  kind: DelimitedKind;
  headerAction?: ReactNode;
  onShowText: () => void;
}) {
  const { file, content, editable, edit, dirty, conflicted, saveDraft } = session;
  const [state, setState] = useState(() => {
    const snapshot = edit && tableSnapshots.get(edit);
    if (snapshot) return snapshot;
    const document = parseDelimited(content, kind);
    return createTableEditorState(document, headerChoices.get(session.key) ?? looksLikeHeader(document.rows));
  });
  // Several grid callbacks can run in one event. Apply each to the last result, not an
  // earlier render, and publish the exact serialized draft before the view can be switched.
  const model = useRef({ state, content });
  const [selection, setSelection] = useState<GridSelection>(EMPTY_SELECTION);
  const [menuTarget, setMenuTarget] = useState<GridMenuTarget>("cell");
  const [renaming, setRenaming] = useState<number | undefined>();

  useLayoutEffect(() => {
    if (model.current.content !== content) {
      const snapshot = edit && tableSnapshots.get(edit);
      const next = snapshot ?? tableReducer(state, { type: "load", document: parseDelimited(content, kind) });
      model.current = { state: next, content };
      setState(next);
      setSelection(EMPTY_SELECTION);
    } else if (edit) {
      tableSnapshots.set(edit, state);
    }
  }, [content, edit, kind, state]);

  const update = (action: TableAction): void => {
    if (action.type === "set-header") headerChoices.set(session.key, action.header);
    const previous = model.current;
    const next = tableReducer(previous.state, action);
    if (next === previous.state) return;
    const changed = next.document !== previous.state.document;
    if (changed && !editable) return;
    const text = changed ? serializeDelimited(next.document.format, next.document.rows) : previous.content;
    model.current = { state: next, content: text };
    setState(next);
    if (changed) session.change(text);
  };

  const run = (command: TableCommand): void => {
    const result = tableCommand(state, selection, command);
    if (!result) return;
    update(result.action);
    if (result.selection) setSelection(result.selection);
  };

  // Discarding is undoable, so an accidental discard can be recovered with Cmd/Ctrl-Z.
  const discard = (): void => {
    const next = tableReducer(state, { type: "replace", document: parseDelimited(file.content, kind) });
    model.current = { state: next, content: file.content };
    setState(next);
    session.discard();
  };

  const keyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (!event.metaKey && !event.ctrlKey) return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      saveDraft();
      return;
    }
    // Text fields, including the cell editor, keep their own undo.
    if (!editable || isTextField(event.target)) return;
    if (key === "z" || key === "y") {
      event.preventDefault();
      update({ type: key === "y" || event.shiftKey ? "redo" : "undo" });
    }
  };

  const commands: TableCommands = { state, selection, editable, run };
  const malformed = state.document.malformedRows ?? 0;
  const openRename = (): void => setRenaming(selectedColumn(selection));

  return (
    <section className="canvas-file canvas-table" data-semantic-id="table-file" onKeyDown={keyDown}>
      <CanvasContentHead className="canvas-file-head" title={<CanvasFileName name={file.name} path={file.path} />}>
        {dirty ? <span className="canvas-table-dirty" title="Unsaved changes">Edited</span> : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Show as text"
          title={conflicted ? "Choose a version first" : "Show as text"}
          disabled={conflicted}
          onClick={onShowText}
        >
          <FileText aria-hidden="true" />
        </Button>
        <DocumentActions session={session} discard={discard} />
        {headerAction}
      </CanvasContentHead>
      <FileNotice file={file} />
      {malformed > 0 ? (
        <p className="canvas-file-notice" data-semantic-id="table-file-unbalanced-quotes">
          {malformed === 1 ? "One row has" : `${malformed.toLocaleString()} rows have`} an unmatched quote, so
          some cells may be split differently than intended. Show as text to check.
        </p>
      ) : null}
      <DocumentStatus session={session} kind="table" discard={discard} />
      <TableToolbar commands={commands} dispatch={update} onRename={openRename} />
      <TableContextMenu commands={commands} target={menuTarget} onRename={openRename}>
        <TableGrid
          state={state}
          editable={editable}
          label={editable ? `Edit ${file.name}` : file.name}
          selection={selection}
          onSelectionChange={setSelection}
          dispatch={update}
          onMenuTarget={setMenuTarget}
        />
      </TableContextMenu>
      {renaming === undefined ? null : (
        <RenameColumnDialog
          name={columnNames(state)[renaming] ?? ""}
          onClose={() => setRenaming(undefined)}
          onRename={(name) => {
            update({ type: "set-cells", edits: [{ row: 0, column: renaming, value: name }] });
            setRenaming(undefined);
          }}
        />
      )}
    </section>
  );
}

function RenameColumnDialog({
  name,
  onClose,
  onRename,
}: {
  name: string;
  onClose: () => void;
  onRename: (name: string) => void;
}) {
  const [value, setValue] = useState(name);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-sm">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            onRename(value);
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename column</DialogTitle>
          </DialogHeader>
          <Input aria-label="Column name" value={value} autoFocus onChange={(event) => setValue(event.target.value)} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">Rename</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The first lines of a large file, up to the text view limit, as a read-only file. */
function textStart(file: CanvasTextFileContent): string {
  if (file.content.length <= TEXT_VIEW_MAX_BYTES) return file.content;
  const cut = file.content.lastIndexOf("\n", TEXT_VIEW_MAX_BYTES);
  return file.content.slice(0, cut > 0 ? cut + 1 : TEXT_VIEW_MAX_BYTES);
}

function LargeTextNotice({ file }: { file: CanvasTextFileContent }) {
  const limit = formatBytes(TEXT_VIEW_MAX_BYTES);
  return (
    <p className="canvas-file-notice" data-semantic-id="table-file-text-start">
      {file.truncated
        ? `This file is ${formatBytes(file.size)}, too large to open as a table. Showing its first ${limit} as text.`
        : `Showing the first ${limit} of the saved file, read only. Edit it as a table; unsaved table edits stay there.`}
    </p>
  );
}

function isTextField(target: EventTarget): boolean {
  return target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;
}

function readStoredMode(): TableMode {
  try {
    return localStorage.getItem(TABLE_MODE_STORAGE_KEY) === "text" ? "text" : "table";
  } catch {
    return "table";
  }
}

function writeStoredMode(mode: TableMode): void {
  try {
    localStorage.setItem(TABLE_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage can be disabled without preventing the view from changing for this tab.
  }
}
