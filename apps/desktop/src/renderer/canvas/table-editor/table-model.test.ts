import { describe, expect, it } from "vitest";

import { parseDelimited, serializeDelimited } from "./delimited-text.js";
import {
  MAX_HISTORY,
  MAX_HISTORY_ROWS,
  canRedo,
  canUndo,
  columnLetter,
  createTableEditorState,
  fileRowForEdit,
  fileRowIndex,
  looksLikeHeader,
  showsFileOrder,
  tableReducer,
  visibleRowCount,
  type TableAction,
  type TableEditorState,
} from "./table-model.js";

function open(text: string, header = true): TableEditorState {
  const table = parseDelimited(text);
  return createTableEditorState({ format: table.format, rows: table.rows }, header);
}

function run(state: TableEditorState, ...actions: TableAction[]): TableEditorState {
  return actions.reduce(tableReducer, state);
}

function text(state: TableEditorState): string {
  return serializeDelimited(state.document.format, state.document.rows);
}

function shown(state: TableEditorState): string[] {
  return Array.from({ length: visibleRowCount(state) }, (_value, row) => {
    const index = fileRowIndex(state, row);
    return index === undefined ? "?" : (state.document.rows[index]?.cells[0] ?? "");
  });
}

const PEOPLE = "name,age\nCara,31\nAli,9\nBea,\nDev,120\n";

describe("table editing", () => {
  it("edits cells, keeping untouched rows byte for byte", () => {
    const state = run(open("\"a\",\"b\"\r\n\"1\",\"2\"\r\n"), {
      type: "set-cells",
      edits: [{ row: 1, column: 0, value: "x" }],
    });
    expect(text(state)).toBe("\"a\",\"b\"\r\n\"x\",\"2\"\r\n");
  });

  it("adds rows when a paste reaches past the end", () => {
    const state = run(open("a,b\n1,2\n"), {
      type: "set-cells",
      edits: [
        { row: 2, column: 0, value: "3" },
        { row: 2, column: 1, value: "4" },
        { row: 3, column: 0, value: "5" },
      ],
    });
    expect(text(state)).toBe("a,b\n1,2\n3,4\n5,\n");
  });

  it("ignores edits that change nothing", () => {
    const state = open("a,b\n");
    expect(run(state, { type: "set-cells", edits: [{ row: 0, column: 0, value: "a" }] })).toBe(state);
    expect(run(state, { type: "set-cells", edits: [{ row: 0, column: 5, value: "" }] })).toBe(state);
  });

  it("inserts, deletes and moves rows", () => {
    let state = open("h\n1\n2\n3\n");
    state = run(state, { type: "insert-rows", at: 2, count: 1 });
    expect(text(state)).toBe("h\n1\n\n2\n3\n");
    state = run(state, { type: "delete-rows", rows: [1, 2] });
    expect(text(state)).toBe("h\n2\n3\n");
    state = run(state, { type: "move-row", from: 2, to: 1 });
    expect(text(state)).toBe("h\n3\n2\n");
  });

  it("keeps the file's line endings when rows move to the end", () => {
    const state = run(open("a\r\nb\r\nc"), { type: "move-row", from: 0, to: 2 });
    expect(text(state)).toBe("b\r\nc\r\na");
  });

  it("inserts, deletes and moves columns", () => {
    let state = open("a,b,c\n1,2,3\n\n4\n");
    state = run(state, { type: "insert-column", at: 1 });
    expect(text(state)).toBe("a,,b,c\n1,,2,3\n\n4,\n");
    state = run(state, { type: "delete-columns", columns: [0, 2] });
    expect(text(state)).toBe(",c\n,3\n\n\n");
    state = run(open("a,b,c\n1,2,3\n"), { type: "move-column", from: 0, to: 2 });
    expect(text(state)).toBe("b,c,a\n2,3,1\n");
  });

  it("adds a column to the end of every row", () => {
    const state = run(open("a,b\n1,2\n"), { type: "insert-column", at: 2 });
    expect(text(state)).toBe("a,b,\n1,2,\n");
  });

  it("starts an empty file with one cell", () => {
    expect(run(open("", false), { type: "insert-column", at: 0 }).document.rows).toHaveLength(1);
    const state = run(open("", false), { type: "set-cells", edits: [{ row: 0, column: 1, value: "x" }] });
    expect(text(state)).toBe(",x");
  });
});

describe("table history", () => {
  it("undoes and redoes cell edits and structure changes", () => {
    const start = open("a,b\n1,2\n");
    let state = run(
      start,
      { type: "set-cells", edits: [{ row: 1, column: 0, value: "9" }] },
      { type: "insert-rows", at: 2, count: 1 },
    );
    expect(text(state)).toBe("a,b\n9,2\n,\n");
    state = run(state, { type: "undo" });
    expect(text(state)).toBe("a,b\n9,2\n");
    state = run(state, { type: "undo" });
    expect(text(state)).toBe("a,b\n1,2\n");
    expect(canUndo(state)).toBe(false);
    state = run(state, { type: "redo" }, { type: "redo" });
    expect(text(state)).toBe("a,b\n9,2\n,\n");
    expect(canRedo(state)).toBe(false);
  });

  it("clears redo after a new edit", () => {
    const state = run(
      open("a\n"),
      { type: "set-cells", edits: [{ row: 0, column: 0, value: "b" }] },
      { type: "undo" },
      { type: "set-cells", edits: [{ row: 0, column: 0, value: "c" }] },
    );
    expect(canRedo(state)).toBe(false);
    expect(text(state)).toBe("c\n");
  });

  it("makes reloading undoable", () => {
    const fresh = parseDelimited("new\n");
    const state = run(
      open("old\n"),
      { type: "replace", document: { format: fresh.format, rows: fresh.rows } },
      { type: "undo" },
    );
    expect(text(state)).toBe("old\n");
  });

  it("keeps a bounded number of steps", () => {
    let state = open("0\n");
    for (let step = 1; step <= MAX_HISTORY + 20; step += 1) {
      state = run(state, { type: "set-cells", edits: [{ row: 0, column: 0, value: String(step) }] });
    }
    expect(state.past).toHaveLength(MAX_HISTORY);
  });

  it("keeps fewer structural steps for a very large table", () => {
    const small = open("0\n");
    const count = Math.floor(MAX_HISTORY_ROWS / 2) + 1;
    const rows = Array.from({ length: count }, (_value, id) => ({ id: id + 1_000_000, cells: [String(id)] }));
    let state = createTableEditorState({ format: small.document.format, rows }, false);
    state = run(
      state,
      { type: "set-cells", edits: [{ row: 0, column: 0, value: "edited" }] },
      { type: "insert-rows", at: 0, count: 1 },
      { type: "insert-rows", at: 0, count: 1 },
    );
    // The two structural steps hold more rows than the bound together, so only the newest stays.
    expect(state.past).toHaveLength(1);
    state = run(state, { type: "undo" });
    expect(state.document.rows).toHaveLength(count + 1);
    expect(canUndo(state)).toBe(false);
  });

  it("does not record sort, filter or header changes", () => {
    const state = run(
      open(PEOPLE),
      { type: "set-sort", sort: { column: 0, direction: "ascending" } },
      { type: "set-filter", filter: { text: "a" } },
      { type: "set-header", header: false },
    );
    expect(canUndo(state)).toBe(false);
  });
});

describe("table view", () => {
  it("shows the data rows under the header in file order", () => {
    const state = open(PEOPLE);
    expect(shown(state)).toEqual(["Cara", "Ali", "Bea", "Dev"]);
    expect(showsFileOrder(state.view)).toBe(true);
    expect(shown(run(state, { type: "set-header", header: false }))[0]).toBe("name");
  });

  it("sorts numbers numerically with empty cells last, without changing the file", () => {
    let state = run(open(PEOPLE), { type: "set-sort", sort: { column: 1, direction: "ascending" } });
    expect(shown(state)).toEqual(["Ali", "Cara", "Dev", "Bea"]);
    state = run(state, { type: "set-sort", sort: { column: 1, direction: "descending" } });
    expect(shown(state)).toEqual(["Dev", "Cara", "Ali", "Bea"]);
    expect(text(state)).toBe(PEOPLE);
    expect(showsFileOrder(state.view)).toBe(false);
  });

  it("sorts text naturally and case-insensitively", () => {
    const state = run(open("n\nitem10\nItem2\nitem1\n"), {
      type: "set-sort",
      sort: { column: 0, direction: "ascending" },
    });
    expect(shown(state)).toEqual(["item1", "Item2", "item10"]);
  });

  it("filters by any column or one column", () => {
    const state = open(PEOPLE);
    expect(shown(run(state, { type: "set-filter", filter: { text: "1" } }))).toEqual(["Cara", "Dev"]);
    expect(shown(run(state, { type: "set-filter", filter: { column: 0, text: "A" } }))).toEqual(["Cara", "Ali", "Bea"]);
    expect(run(state, { type: "set-filter", filter: { text: "" } }).view.order).toBeUndefined();
  });

  it("keeps the shown order while typing into a sorted column", () => {
    let state = run(open(PEOPLE), { type: "set-sort", sort: { column: 0, direction: "ascending" } });
    expect(shown(state)).toEqual(["Ali", "Bea", "Cara", "Dev"]);
    state = run(state, { type: "set-cells", edits: [{ row: 2, column: 0, value: "Zed" }] });
    expect(shown(state)).toEqual(["Zed", "Bea", "Cara", "Dev"]);
  });

  it("writes the sorted order only when applied", () => {
    let state = run(open(PEOPLE), { type: "set-sort", sort: { column: 0, direction: "ascending" } });
    state = run(state, { type: "apply-sort" });
    expect(text(state)).toBe("name,age\nAli,9\nBea,\nCara,31\nDev,120\n");
    expect(state.view.sort).toBeUndefined();
    expect(showsFileOrder(state.view)).toBe(true);
    expect(text(run(state, { type: "undo" }))).toBe(PEOPLE);
  });

  it("sorts every row when applied, even rows a filter hides", () => {
    const state = run(
      open(PEOPLE),
      { type: "set-filter", filter: { text: "e" } },
      { type: "set-sort", sort: { column: 0, direction: "descending" } },
      { type: "apply-sort" },
    );
    expect(text(state)).toBe("name,age\nDev,120\nCara,31\nBea,\nAli,9\n");
    expect(shown(state)).toEqual(["Dev", "Bea"]);
  });

  it("shows new rows where they were inserted in a sorted view", () => {
    let state = run(open(PEOPLE), { type: "set-sort", sort: { column: 0, direction: "ascending" } });
    // Insert after "Bea" (file row 3), shown second.
    state = run(state, { type: "insert-rows", at: 4, count: 1, position: 2 });
    expect(shown(state)).toEqual(["Ali", "Bea", "", "Cara", "Dev"]);
    state = run(state, { type: "delete-rows", rows: [fileRowIndex(state, 0) ?? -1] });
    expect(shown(state)).toEqual(["Bea", "", "Cara", "Dev"]);
  });

  it("keeps filtered views when pasting past the end", () => {
    const state = run(open(PEOPLE), { type: "set-filter", filter: { text: "Dev" } });
    const row = fileRowForEdit(state, 1);
    const next = run(state, { type: "set-cells", edits: [{ row, column: 0, value: "Eve" }] });
    expect(shown(next)).toEqual(["Dev", "Eve"]);
  });

  it("follows the sorted column when columns move and drops it when deleted", () => {
    let state = run(open(PEOPLE), { type: "set-sort", sort: { column: 1, direction: "ascending" } });
    state = run(state, { type: "move-column", from: 1, to: 0 });
    expect(state.view.sort?.column).toBe(0);
    state = run(state, { type: "delete-columns", columns: [0] });
    expect(state.view.sort).toBeUndefined();
    expect(showsFileOrder(state.view)).toBe(true);
  });
});

describe("table helpers", () => {
  it("guesses whether the first row names the columns", () => {
    expect(looksLikeHeader(open(PEOPLE).document.rows)).toBe(true);
    expect(looksLikeHeader(open("1,2\n3,4\n").document.rows)).toBe(false);
    expect(looksLikeHeader(open("a,a\n1,2\n").document.rows)).toBe(false);
    expect(looksLikeHeader(open("a,\n1,2\n").document.rows)).toBe(false);
    expect(looksLikeHeader(open("only\n").document.rows)).toBe(false);
  });

  it("names columns like a spreadsheet", () => {
    expect([0, 1, 25, 26, 27, 701, 702].map(columnLetter)).toEqual(["A", "B", "Z", "AA", "AB", "ZZ", "AAA"]);
  });
});
