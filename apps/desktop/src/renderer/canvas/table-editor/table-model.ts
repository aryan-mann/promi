import {
  createRowId,
  type DelimitedFormat,
  type TableRow,
} from "./delimited-text.js";

/**
 * Everything the table editor can change, as a pure reducer.
 *
 * Edits change the file; sorting and filtering only change which rows show and in what order. The
 * view order is worked out when the sort or filter changes, or when rows are added or removed, and is
 * left alone by ordinary cell edits so a row never jumps away from the cell being typed into.
 */

export interface TableDocument {
  readonly format: DelimitedFormat;
  readonly rows: readonly TableRow[];
  /** Rows of the file as read whose quotes do not balance. */
  readonly malformedRows?: number;
}

export type SortDirection = "ascending" | "descending";

export interface TableSort {
  readonly column: number;
  readonly direction: SortDirection;
}

export interface TableFilter {
  /** A column index, or undefined to match any column. */
  readonly column?: number;
  readonly text: string;
}

export interface TableView {
  /** The first row names the columns instead of showing as data. */
  readonly header: boolean;
  readonly sort?: TableSort;
  readonly filter?: TableFilter;
  /** File row indices in display order, or undefined to show the data rows in file order. */
  readonly order?: readonly number[];
}

export interface CellEdit {
  /** Index into the file's rows; past the end adds rows. */
  readonly row: number;
  readonly column: number;
  readonly value: string;
}

type HistoryEntry =
  | { readonly kind: "cells"; readonly changes: readonly RowChange[] }
  | { readonly kind: "document"; readonly before: TableDocument; readonly after: TableDocument };

interface RowChange {
  readonly index: number;
  readonly before: TableRow;
  readonly after: TableRow;
}

export interface TableEditorState {
  readonly document: TableDocument;
  readonly view: TableView;
  readonly past: readonly HistoryEntry[];
  readonly future: readonly HistoryEntry[];
}

export type TableAction =
  | { readonly type: "set-cells"; readonly edits: readonly CellEdit[] }
  | {
    readonly type: "insert-rows";
    /** File index of the first new row. */
    readonly at: number;
    readonly count: number;
    /** Where the new rows show in a sorted or filtered view. */
    readonly position?: number;
  }
  | { readonly type: "delete-rows"; readonly rows: readonly number[] }
  | { readonly type: "move-row"; readonly from: number; readonly to: number }
  | { readonly type: "insert-column"; readonly at: number }
  | { readonly type: "delete-columns"; readonly columns: readonly number[] }
  | { readonly type: "move-column"; readonly from: number; readonly to: number }
  | { readonly type: "apply-sort" }
  /** Swap in another version of the file as an undoable step, as discarding does. */
  | { readonly type: "replace"; readonly document: TableDocument }
  /** Start over from a version of the file, with no history, as following the disk does. */
  | { readonly type: "load"; readonly document: TableDocument }
  | { readonly type: "set-header"; readonly header: boolean }
  | { readonly type: "set-sort"; readonly sort: TableSort | undefined }
  | { readonly type: "set-filter"; readonly filter: TableFilter | undefined }
  | { readonly type: "undo" }
  | { readonly type: "redo" };

/** Old steps are dropped past this, oldest first. */
export const MAX_HISTORY = 200;
/**
 * Steps are also dropped once together they hold this many row references. A structural step
 * keeps the whole previous row list, so a very large table keeps fewer of those.
 */
export const MAX_HISTORY_ROWS = 4_000_000;

export function createTableEditorState(document: TableDocument, header: boolean): TableEditorState {
  return { document, view: { header }, past: [], future: [] };
}

export function tableReducer(state: TableEditorState, action: TableAction): TableEditorState {
  switch (action.type) {
    case "set-cells":
      return setCells(state, action.edits);
    case "insert-rows":
      return insertRows(state, action.at, action.count, action.position);
    case "delete-rows":
      return deleteRows(state, action.rows);
    case "move-row":
      return moveRow(state, action.from, action.to);
    case "insert-column":
      return insertColumn(state, action.at);
    case "delete-columns":
      return deleteColumns(state, action.columns);
    case "move-column":
      return moveColumn(state, action.from, action.to);
    case "apply-sort":
      return applySort(state);
    case "replace":
      return replaceDocument(state, action.document);
    case "load":
      return { document: action.document, view: viewFor(action.document, state.view), past: [], future: [] };
    case "set-header":
      return withView(state, { ...state.view, header: action.header });
    case "set-sort":
      return withView(state, { ...state.view, sort: action.sort });
    case "set-filter":
      return withView(state, {
        ...state.view,
        filter: action.filter && action.filter.text !== "" ? action.filter : undefined,
      });
    case "undo":
      return undo(state);
    case "redo":
      return redo(state);
  }
}

/** Counted once per rows array, since every render of a large table asks again. */
const columnCounts = new WeakMap<readonly TableRow[], number>();

export function columnCount(rows: readonly TableRow[]): number {
  const known = columnCounts.get(rows);
  if (known !== undefined) return known;
  let count = 0;
  for (const row of rows) if (row.cells.length > count) count = row.cells.length;
  columnCounts.set(rows, count);
  return count;
}

/** Rows shown under the column names. */
export function visibleRowCount(state: TableEditorState): number {
  return state.view.order?.length ?? Math.max(0, state.document.rows.length - headerOffset(state.view));
}

/** The file row behind a displayed row, or undefined past the end. */
export function fileRowIndex(state: TableEditorState, displayed: number): number | undefined {
  const order = state.view.order;
  if (order) return order[displayed];
  const index = displayed + headerOffset(state.view);
  return index < state.document.rows.length ? index : undefined;
}

/** Map a displayed row to a file row, allowing positions past the end for new rows. */
export function fileRowForEdit(state: TableEditorState, displayed: number): number {
  const shown = visibleRowCount(state);
  if (displayed < shown) return fileRowIndex(state, displayed) ?? state.document.rows.length;
  return state.document.rows.length + (displayed - shown);
}

export function canUndo(state: TableEditorState): boolean {
  return state.past.length > 0;
}

export function canRedo(state: TableEditorState): boolean {
  return state.future.length > 0;
}

/** Sorting or filtering hides the file order, so dragging rows is off until they are cleared. */
export function showsFileOrder(view: TableView): boolean {
  return view.order === undefined;
}

/** The first row reads as column names: every cell is filled, distinct and not just a number. */
export function looksLikeHeader(rows: readonly TableRow[]): boolean {
  const first = rows[0]?.cells;
  if (!first || rows.length < 2 || first.length < 1) return false;
  const names = first.map((cell) => cell.trim());
  if (names.some((name) => name === "" || isNumeric(name))) return false;
  return new Set(names).size === names.length;
}

/** Spreadsheet-style column names: A, B, … Z, AA, AB … */
export function columnLetter(index: number): string {
  let name = "";
  let remaining = index + 1;
  while (remaining > 0) {
    const digit = (remaining - 1) % 26;
    name = String.fromCharCode(65 + digit) + name;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return name;
}

function headerOffset(view: TableView): number {
  return view.header ? 1 : 0;
}

function setCells(state: TableEditorState, edits: readonly CellEdit[]): TableEditorState {
  if (edits.length === 0) return state;
  const rows = [...state.document.rows];
  const width = Math.max(1, columnCount(rows));
  const added: number[] = [];
  const touched = new Map<number, string[]>();
  for (const edit of edits) {
    while (rows.length <= edit.row) {
      added.push(rows.length);
      rows.push({ id: createRowId(), cells: Array.from({ length: width }, () => "") });
    }
    const row = rows[edit.row];
    if (!row) continue;
    let cells = touched.get(edit.row);
    if (!cells) {
      cells = [...row.cells];
      touched.set(edit.row, cells);
    }
    if (edit.column >= cells.length && edit.value === "") continue;
    while (cells.length <= edit.column) cells.push("");
    cells[edit.column] = edit.value;
  }
  const changes: RowChange[] = [];
  for (const [index, cells] of touched) {
    const before = rows[index];
    if (!before || sameValues(before.cells, cells)) continue;
    const after = { ...before, cells };
    rows[index] = after;
    changes.push({ index, before, after });
  }
  if (added.length > 0) {
    const document = { ...state.document, rows };
    const order = state.view.order ? [...state.view.order, ...added] : undefined;
    return commit(state, { kind: "document", before: state.document, after: document }, {
      ...state.view,
      ...(order ? { order } : {}),
    });
  }
  if (changes.length === 0) return state;
  return commit(state, { kind: "cells", changes }, state.view);
}

function insertRows(state: TableEditorState, at: number, count: number, position?: number): TableEditorState {
  if (count < 1) return state;
  const rows = [...state.document.rows];
  const start = Math.max(0, Math.min(at, rows.length));
  const width = Math.max(1, columnCount(rows));
  const created = Array.from({ length: count }, () => ({
    id: createRowId(),
    cells: Array.from({ length: width }, () => ""),
  }));
  rows.splice(start, 0, ...created);
  let order = state.view.order?.map((index) => (index >= start ? index + count : index));
  if (order) {
    const newIndices = created.map((_row, offset) => start + offset);
    const slot = Math.max(0, Math.min(position ?? order.length, order.length));
    order = [...order.slice(0, slot), ...newIndices, ...order.slice(slot)];
  }
  return commitDocument(state, rows, order ? { ...state.view, order } : state.view);
}

function deleteRows(state: TableEditorState, indices: readonly number[]): TableEditorState {
  const doomed = new Set(indices.filter((index) => index >= 0 && index < state.document.rows.length));
  if (doomed.size === 0) return state;
  const rows = state.document.rows.filter((_row, index) => !doomed.has(index));
  const shift = shiftAfterRemoval(state.document.rows.length, doomed);
  const order = state.view.order
    ?.filter((index) => !doomed.has(index))
    .map((index) => shift[index] ?? index);
  return commitDocument(state, rows, order ? { ...state.view, order } : state.view);
}

function moveRow(state: TableEditorState, from: number, to: number): TableEditorState {
  const rows = [...state.document.rows];
  if (from === to || !rows[from] || to < 0 || to >= rows.length) return state;
  const [moved] = rows.splice(from, 1);
  if (!moved) return state;
  rows.splice(to, 0, moved);
  return commitDocument(state, rows, state.view);
}

function insertColumn(state: TableEditorState, at: number): TableEditorState {
  const rows = state.document.rows.length === 0
    ? [{ id: createRowId(), cells: [""] }]
    : state.document.rows.map((row) => {
      // Rows that stop before the new column have nothing to shift along.
      if (isBlank(row) || row.cells.length < at) return row;
      const cells = [...row.cells];
      cells.splice(at, 0, "");
      return { ...row, cells };
    });
  const shift = (column: number) => (column >= at ? column + 1 : column);
  return commitDocument(state, rows, remapColumns(state.view, shift));
}

function deleteColumns(state: TableEditorState, columns: readonly number[]): TableEditorState {
  const doomed = new Set(columns);
  if (doomed.size === 0) return state;
  const rows = state.document.rows.map((row) => {
    if (isBlank(row) || !row.cells.some((_cell, index) => doomed.has(index))) return row;
    const cells = row.cells.filter((_cell, index) => !doomed.has(index));
    return { ...row, cells: cells.length > 0 ? cells : [""] };
  });
  const shift = (column: number) =>
    doomed.has(column) ? undefined : column - [...doomed].filter((removed) => removed < column).length;
  return commitDocument(state, rows, remapColumns(state.view, shift));
}

function moveColumn(state: TableEditorState, from: number, to: number): TableEditorState {
  if (from === to || from < 0 || to < 0) return state;
  const reach = Math.max(from, to);
  const rows = state.document.rows.map((row) => {
    if (isBlank(row) || row.cells.length <= Math.min(from, to)) return row;
    const cells = [...row.cells];
    while (cells.length <= reach) cells.push("");
    const [moved] = cells.splice(from, 1);
    cells.splice(to, 0, moved ?? "");
    return { ...row, cells };
  });
  const shift = (column: number) => {
    if (column === from) return to;
    if (from < to && column > from && column <= to) return column - 1;
    if (to < from && column >= to && column < from) return column + 1;
    return column;
  };
  return commitDocument(state, rows, remapColumns(state.view, shift));
}

function applySort(state: TableEditorState): TableEditorState {
  const sort = state.view.sort;
  if (!sort) return state;
  const offset = headerOffset(state.view);
  const all = state.document.rows;
  const sorted = sortIndices(all, range(offset, all.length), sort).map((index) => all[index]);
  const rows = [...all.slice(0, offset), ...sorted].filter((row): row is TableRow => row !== undefined);
  const { sort: _applied, order: _shown, ...rest } = state.view;
  return commitDocument(state, rows, rest);
}

function replaceDocument(state: TableEditorState, document: TableDocument): TableEditorState {
  if (document === state.document) return state;
  return commit(state, { kind: "document", before: state.document, after: document }, viewFor(document, state.view));
}

function commitDocument(state: TableEditorState, rows: readonly TableRow[], view: TableView): TableEditorState {
  const document = { ...state.document, rows };
  // Callers that placed new rows in the current order keep it; otherwise it is worked out again.
  const keepOrder = view !== state.view && view.order !== undefined && Boolean(view.sort || view.filter);
  const next = keepOrder ? view : viewFor(document, view);
  return commit(state, { kind: "document", before: state.document, after: document }, next);
}

function commit(state: TableEditorState, entry: HistoryEntry, view: TableView): TableEditorState {
  const document = entry.kind === "document" ? entry.after : applyChanges(state.document, entry.changes, "after");
  return { document, view, past: trimHistory([...state.past, entry]), future: [] };
}

/** Keep the newest steps within both bounds, always keeping the latest one. */
function trimHistory(past: readonly HistoryEntry[]): readonly HistoryEntry[] {
  let start = Math.max(0, past.length - MAX_HISTORY);
  let rows = 0;
  for (let index = past.length - 1; index >= start; index -= 1) {
    rows += historyRows(past[index] as HistoryEntry);
    if (rows > MAX_HISTORY_ROWS && index < past.length - 1) {
      start = index + 1;
      break;
    }
  }
  return start === 0 ? past : past.slice(start);
}

function historyRows(entry: HistoryEntry): number {
  return entry.kind === "document" ? entry.before.rows.length : entry.changes.length;
}

function undo(state: TableEditorState): TableEditorState {
  const entry = state.past.at(-1);
  if (!entry) return state;
  const document = entry.kind === "document" ? entry.before : applyChanges(state.document, entry.changes, "before");
  return {
    document,
    view: entry.kind === "document" ? viewFor(document, state.view) : state.view,
    past: state.past.slice(0, -1),
    future: [...state.future, entry],
  };
}

function redo(state: TableEditorState): TableEditorState {
  const entry = state.future.at(-1);
  if (!entry) return state;
  const document = entry.kind === "document" ? entry.after : applyChanges(state.document, entry.changes, "after");
  return {
    document,
    view: entry.kind === "document" ? viewFor(document, state.view) : state.view,
    past: [...state.past, entry],
    future: state.future.slice(0, -1),
  };
}

function applyChanges(document: TableDocument, changes: readonly RowChange[], side: "before" | "after"): TableDocument {
  const rows = [...document.rows];
  for (const change of changes) rows[change.index] = change[side];
  return { ...document, rows };
}

function withView(state: TableEditorState, view: TableView): TableEditorState {
  return { ...state, view: viewFor(state.document, view) };
}

/** Work out which rows show, and in what order, for a sort and filter. */
export function viewFor(document: TableDocument, view: TableView): TableView {
  const { order: _previous, ...spec } = view;
  if (!spec.sort && !spec.filter) return spec;
  const rows = document.rows;
  let indices = range(headerOffset(view), rows.length);
  const filter = spec.filter;
  if (filter) {
    const needle = filter.text.toLocaleLowerCase();
    indices = indices.filter((index) => {
      const cells = rows[index]?.cells ?? [];
      return filter.column === undefined
        ? cells.some((cell) => cell.toLocaleLowerCase().includes(needle))
        : (cells[filter.column] ?? "").toLocaleLowerCase().includes(needle);
    });
  }
  return { ...spec, order: spec.sort ? sortIndices(rows, indices, spec.sort) : indices };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Numbers in numeric order, then text; empty cells always last; ties keep file order. */
function sortIndices(rows: readonly TableRow[], indices: readonly number[], sort: TableSort): number[] {
  const sign = sort.direction === "ascending" ? 1 : -1;
  const keys = new Map(indices.map((index) => [index, sortKey(rows[index]?.cells[sort.column] ?? "")]));
  return [...indices].sort((left, right) => {
    const a = keys.get(left);
    const b = keys.get(right);
    if (!a || !b) return left - right;
    if (a.empty !== b.empty) return a.empty ? 1 : -1;
    let order = 0;
    if (a.number !== undefined && b.number !== undefined) order = a.number - b.number;
    else if (a.number !== undefined) order = -1;
    else if (b.number !== undefined) order = 1;
    else order = collator.compare(a.text, b.text);
    return order === 0 ? left - right : order * sign;
  });
}

function sortKey(value: string): { empty: boolean; number?: number; text: string } {
  const text = value.trim();
  if (text === "") return { empty: true, text };
  return isNumeric(text) ? { empty: false, number: Number(text.replaceAll(",", "")), text } : { empty: false, text };
}

function isNumeric(text: string): boolean {
  return /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(text) && /\d/.test(text);
}

function remapColumns(view: TableView, shift: (column: number) => number | undefined): TableView {
  const { sort, filter, ...rest } = view;
  const sortColumn = sort ? shift(sort.column) : undefined;
  const filterColumn = filter?.column === undefined ? undefined : shift(filter.column);
  return {
    ...rest,
    ...(sort && sortColumn !== undefined ? { sort: { ...sort, column: sortColumn } } : {}),
    ...(filter && (filter.column === undefined || filterColumn !== undefined)
      ? { filter: { ...filter, ...(filterColumn === undefined ? {} : { column: filterColumn }) } }
      : {}),
  };
}

function shiftAfterRemoval(length: number, removed: ReadonlySet<number>): number[] {
  const shift: number[] = [];
  let seen = 0;
  for (let index = 0; index < length; index += 1) {
    if (removed.has(index)) seen += 1;
    else shift[index] = index - seen;
  }
  return shift;
}

function range(start: number, end: number): number[] {
  return Array.from({ length: Math.max(0, end - start) }, (_value, offset) => start + offset);
}

function isBlank(row: TableRow): boolean {
  return row.cells.length === 1 && row.cells[0] === "";
}

function sameValues(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
