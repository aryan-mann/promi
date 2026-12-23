import { CompactSelection, type GridSelection } from "@glideapps/glide-data-grid";
import { describe, expect, it } from "vitest";

import { parseDelimited, serializeDelimited } from "./delimited-text.js";
import { gridTheme } from "./grid-theme.js";
import {
  cellSelection,
  columnSelection,
  commandAvailable,
  EMPTY_SELECTION,
  selectedColumns,
  selectedRows,
  tableCommand,
  type TableCommand,
} from "./table-commands.js";
import {
  createTableEditorState,
  fileRowIndex,
  tableReducer,
  visibleRowCount,
  type TableEditorState,
} from "./table-model.js";

const PEOPLE = "name,age\nCara,31\nAli,9\nBea,\nDev,120\n";

function open(text = PEOPLE, header = true): TableEditorState {
  const table = parseDelimited(text);
  return createTableEditorState({ format: table.format, rows: table.rows }, header);
}

function apply(state: TableEditorState, selection: GridSelection, command: TableCommand): TableEditorState {
  const result = tableCommand(state, selection, command);
  if (!result) throw new Error(`${command} was not available`);
  return tableReducer(state, result.action);
}

function text(state: TableEditorState): string {
  return serializeDelimited(state.document.format, state.document.rows);
}

function names(state: TableEditorState): string[] {
  return Array.from({ length: visibleRowCount(state) }, (_value, row) =>
    state.document.rows[fileRowIndex(state, row) ?? -1]?.cells[0] ?? "?");
}

function rows(...indices: number[]): GridSelection {
  return { ...EMPTY_SELECTION, rows: indices.reduce((all, index) => all.add(index), CompactSelection.empty()) };
}

describe("table selection", () => {
  it("reads whole rows and columns, or the cell range", () => {
    expect(selectedRows(rows(1, 3))).toEqual([1, 3]);
    expect(selectedColumns(columnSelection(2))).toEqual([2]);
    const range: GridSelection = {
      ...EMPTY_SELECTION,
      current: { cell: [1, 2], range: { x: 1, y: 2, width: 2, height: 3 }, rangeStack: [] },
    };
    expect(selectedRows(range)).toEqual([2, 3, 4]);
    expect(selectedColumns(range)).toEqual([1, 2]);
  });
});

describe("table commands", () => {
  it("inserts rows above and below the selected row, under the header", () => {
    expect(text(apply(open(), cellSelection(0, 0), "insert-row-above"))).toBe("name,age\n,\nCara,31\nAli,9\nBea,\nDev,120\n");
    expect(text(apply(open(), cellSelection(0, 0), "insert-row-below"))).toBe("name,age\nCara,31\n,\nAli,9\nBea,\nDev,120\n");
    expect(text(apply(open(), EMPTY_SELECTION, "insert-row-below"))).toBe(`${PEOPLE},\n`);
  });

  it("selects the new row so typing fills it in", () => {
    expect(tableCommand(open(), cellSelection(1, 2), "insert-row-below")?.selection?.current?.cell).toEqual([1, 3]);
  });

  it("deletes the selected rows in a sorted view", () => {
    let state = tableReducer(open(), { type: "set-sort", sort: { column: 0, direction: "ascending" } });
    state = apply(state, rows(0, 1), "delete-rows");
    expect(text(state)).toBe("name,age\nCara,31\nDev,120\n");
    expect(names(state)).toEqual(["Cara", "Dev"]);
  });

  it("moves rows only in file order and never above the header", () => {
    const state = open();
    expect(text(apply(state, rows(1), "move-row-up"))).toBe("name,age\nAli,9\nCara,31\nBea,\nDev,120\n");
    expect(commandAvailable(state, rows(0), "move-row-up")).toBe(false);
    expect(commandAvailable(state, rows(3), "move-row-down")).toBe(false);
    expect(commandAvailable(state, rows(1, 2), "move-row-up")).toBe(false);
    const sorted = tableReducer(state, { type: "set-sort", sort: { column: 0, direction: "ascending" } });
    expect(commandAvailable(sorted, rows(1), "move-row-up")).toBe(false);
  });

  it("inserts, moves and deletes columns", () => {
    expect(text(apply(open("a,b\n1,2\n"), columnSelection(0), "insert-column-right"))).toBe("a,,b\n1,,2\n");
    expect(text(apply(open("a,b\n1,2\n"), columnSelection(0), "insert-column-left"))).toBe(",a,b\n,1,2\n");
    expect(text(apply(open("a,b\n1,2\n"), columnSelection(0), "move-column-right"))).toBe("b,a\n2,1\n");
    expect(text(apply(open("a,b\n1,2\n"), columnSelection(1), "delete-columns"))).toBe("a\n1\n");
    expect(commandAvailable(open("a,b\n1,2\n"), columnSelection(1), "move-column-right")).toBe(false);
  });

  it("keeps at least one column", () => {
    const all: GridSelection = { ...EMPTY_SELECTION, columns: CompactSelection.fromSingleSelection([0, 2]) };
    expect(commandAvailable(open("a,b\n1,2\n"), all, "delete-columns")).toBe(false);
  });

  it("sorts by the selected column without changing the file", () => {
    const state = apply(open(), cellSelection(1, 0), "sort-descending");
    expect(names(state)).toEqual(["Dev", "Cara", "Ali", "Bea"]);
    expect(text(state)).toBe(PEOPLE);
  });

  it("needs a selection for commands that act on one", () => {
    for (const command of ["delete-rows", "move-row-up", "move-column-left", "sort-ascending"] as const) {
      expect(commandAvailable(open(), EMPTY_SELECTION, command)).toBe(false);
    }
  });
});

describe("grid theme", () => {
  it("draws the grid with Promi's colours and font", () => {
    const theme = gridTheme({
      accent: "rgb(1, 1, 1)",
      accentContrast: "rgb(2, 2, 2)",
      accentSoft: "rgba(1, 1, 1, 0.1)",
      bg: "rgb(3, 3, 3)",
      header: "rgb(4, 4, 4)",
      headerHover: "rgb(5, 5, 5)",
      rowLine: "rgb(11, 11, 11)",
      stripe: "rgb(12, 12, 12)",
      border: "rgb(6, 6, 6)",
      borderSoft: "rgb(7, 7, 7)",
      text: "rgb(8, 8, 8)",
      textDim: "rgb(9, 9, 9)",
      textFaint: "rgb(10, 10, 10)",
      font: "Inter",
    });
    expect(theme).toMatchObject({
      accentColor: "rgb(1, 1, 1)",
      bgCell: "rgb(3, 3, 3)",
      bgHeader: "rgb(4, 4, 4)",
      textDark: "rgb(8, 8, 8)",
      borderColor: "rgb(7, 7, 7)",
      horizontalBorderColor: "rgb(11, 11, 11)",
      fontFamily: "Inter",
    });
  });
});
