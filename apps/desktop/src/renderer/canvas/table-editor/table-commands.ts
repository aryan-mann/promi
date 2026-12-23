import { CompactSelection, type GridSelection } from "@glideapps/glide-data-grid";

import {
  columnCount,
  fileRowIndex,
  showsFileOrder,
  visibleRowCount,
  type SortDirection,
  type TableAction,
  type TableEditorState,
} from "./table-model.js";

/**
 * Row and column commands shared by the toolbar menus and the right-click menu. They act on the
 * grid selection, which is in displayed positions, and turn it into file positions for the reducer.
 */

export type TableCommand =
  | "insert-row-above"
  | "insert-row-below"
  | "delete-rows"
  | "move-row-up"
  | "move-row-down"
  | "insert-column-left"
  | "insert-column-right"
  | "delete-columns"
  | "move-column-left"
  | "move-column-right"
  | "sort-ascending"
  | "sort-descending";

export interface CommandResult {
  readonly action: TableAction;
  /** Where the selection goes afterwards, so a moved row or column stays selected. */
  readonly selection?: GridSelection;
}

export const EMPTY_SELECTION: GridSelection = {
  columns: CompactSelection.empty(),
  rows: CompactSelection.empty(),
};

/** Displayed rows the user picked: whole rows when selected by number, otherwise the cell range. */
export function selectedRows(selection: GridSelection): number[] {
  if (selection.rows.length > 0) return selection.rows.toArray();
  const range = selection.current?.range;
  if (!range) return [];
  return Array.from({ length: range.height }, (_value, offset) => range.y + offset);
}

/** Columns the user picked: whole columns when selected by header, otherwise the cell range. */
export function selectedColumns(selection: GridSelection): number[] {
  if (selection.columns.length > 0) return selection.columns.toArray();
  const range = selection.current?.range;
  if (!range) return [];
  return Array.from({ length: range.width }, (_value, offset) => range.x + offset);
}

export function tableCommand(
  state: TableEditorState,
  selection: GridSelection,
  command: TableCommand,
): CommandResult | undefined {
  const rows = selectedRows(selection).filter((row) => row < visibleRowCount(state));
  const columns = selectedColumns(selection);
  const width = Math.max(1, columnCount(state.document.rows));
  const firstRow = rows[0];
  const lastRow = rows.at(-1);
  const firstColumn = columns[0];
  const lastColumn = columns.at(-1);

  switch (command) {
    case "insert-row-above":
    case "insert-row-below": {
      const below = command === "insert-row-below";
      const anchor = below ? lastRow : firstRow;
      if (anchor === undefined) {
        // With nothing selected, a new row goes at the end.
        const position = visibleRowCount(state);
        return {
          action: { type: "insert-rows", at: state.document.rows.length, count: 1, position },
          selection: cellSelection(firstColumn ?? 0, position),
        };
      }
      const file = fileRowIndex(state, anchor);
      if (file === undefined) return undefined;
      const position = below ? anchor + 1 : anchor;
      return {
        action: { type: "insert-rows", at: below ? file + 1 : file, count: 1, position },
        selection: cellSelection(firstColumn ?? 0, position),
      };
    }
    case "delete-rows": {
      const files = rows.map((row) => fileRowIndex(state, row)).filter((row) => row !== undefined);
      if (files.length === 0) return undefined;
      return { action: { type: "delete-rows", rows: files }, selection: EMPTY_SELECTION };
    }
    case "move-row-up":
    case "move-row-down": {
      if (!showsFileOrder(state.view) || rows.length !== 1 || firstRow === undefined) return undefined;
      const target = command === "move-row-up" ? firstRow - 1 : firstRow + 1;
      if (target < 0) return undefined;
      const from = fileRowIndex(state, firstRow);
      const to = fileRowIndex(state, target);
      if (from === undefined || to === undefined) return undefined;
      return {
        action: { type: "move-row", from, to },
        selection: { ...rowSelection(target), current: shiftedCurrent(selection, 0, target - firstRow) },
      };
    }
    case "insert-column-left":
    case "insert-column-right": {
      const right = command === "insert-column-right";
      const anchor = (right ? lastColumn : firstColumn) ?? (right ? width - 1 : 0);
      const at = right ? anchor + 1 : anchor;
      return { action: { type: "insert-column", at }, selection: columnSelection(at) };
    }
    case "delete-columns": {
      if (columns.length === 0 || columns.length >= width) return undefined;
      return { action: { type: "delete-columns", columns }, selection: EMPTY_SELECTION };
    }
    case "move-column-left":
    case "move-column-right": {
      if (columns.length !== 1 || firstColumn === undefined) return undefined;
      const to = command === "move-column-left" ? firstColumn - 1 : firstColumn + 1;
      if (to < 0 || to >= width) return undefined;
      return { action: { type: "move-column", from: firstColumn, to }, selection: columnSelection(to) };
    }
    case "sort-ascending":
    case "sort-descending": {
      if (firstColumn === undefined) return undefined;
      const direction: SortDirection = command === "sort-ascending" ? "ascending" : "descending";
      return { action: { type: "set-sort", sort: { column: firstColumn, direction } } };
    }
  }
}

/** Whether a command can run on this selection, for disabling menu items. */
export function commandAvailable(
  state: TableEditorState,
  selection: GridSelection,
  command: TableCommand,
): boolean {
  return tableCommand(state, selection, command) !== undefined;
}

export function cellSelection(column: number, row: number): GridSelection {
  return {
    ...EMPTY_SELECTION,
    current: { cell: [column, row], range: { x: column, y: row, width: 1, height: 1 }, rangeStack: [] },
  };
}

export function columnSelection(column: number): GridSelection {
  return { ...EMPTY_SELECTION, columns: CompactSelection.fromSingleSelection(column) };
}

function rowSelection(row: number): GridSelection {
  return { ...EMPTY_SELECTION, rows: CompactSelection.fromSingleSelection(row) };
}

function shiftedCurrent(selection: GridSelection, columns: number, rows: number): GridSelection["current"] {
  const current = selection.current;
  if (!current) return undefined;
  const [column, row] = current.cell;
  return {
    cell: [column + columns, row + rows],
    range: { ...current.range, x: current.range.x + columns, y: current.range.y + rows },
    rangeStack: [],
  };
}
