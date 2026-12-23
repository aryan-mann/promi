import "@glideapps/glide-data-grid/dist/index.css";

import {
  DataEditor,
  GridCellKind,
  type DataEditorRef,
  type DrawHeaderCallback,
  type EditListItem,
  type GridCell,
  type GridColumn,
  type GridSelection,
  type Item,
} from "@glideapps/glide-data-grid";
import { useCallback, useMemo, useState, type Ref } from "react";

import type { TableRow } from "./delimited-text.js";
import { useGridTheme } from "./grid-theme.js";
import { cellSelection, columnSelection } from "./table-commands.js";
import {
  columnCount,
  columnLetter,
  fileRowForEdit,
  fileRowIndex,
  showsFileOrder,
  visibleRowCount,
  type CellEdit,
  type TableAction,
  type TableEditorState,
} from "./table-model.js";

export type GridMenuTarget = "cell" | "column";

// Glide shows its cell editor in an element with this id, outside the grid's clipped scroller.
const PORTAL_ID = "portal";
if (typeof document !== "undefined" && !document.getElementById(PORTAL_ID)) {
  const portal = document.createElement("div");
  portal.id = PORTAL_ID;
  portal.className = "canvas-table-portal";
  document.body.append(portal);
}

const ROW_HEIGHT = 30;
const HEADER_HEIGHT = 32;
const MIN_COLUMN_WIDTH = 64;
const MAX_ESTIMATED_WIDTH = 320;
// Wide enough for the "New row" hint Glide draws in the first column.
const FIRST_COLUMN_MIN_WIDTH = 104;
/** Column widths are guessed from the first rows so long files open as quickly as short ones. */
const WIDTH_SAMPLE_ROWS = 100;

export interface TableGridProps {
  readonly state: TableEditorState;
  readonly editable: boolean;
  readonly label: string;
  readonly selection: GridSelection;
  readonly onSelectionChange: (selection: GridSelection) => void;
  readonly dispatch: (action: TableAction) => void;
  /** What a right-click landed on, recorded before the context menu opens. */
  readonly onMenuTarget: (target: GridMenuTarget) => void;
  readonly gridRef?: Ref<DataEditorRef>;
}

export function TableGrid({
  state,
  editable,
  label,
  selection,
  onSelectionChange,
  dispatch,
  onMenuTarget,
  gridRef,
}: TableGridProps) {
  const { theme, stripe } = useGridTheme();
  const stripeRow = useCallback((row: number) => (row % 2 === 1 ? stripe : undefined), [stripe]);
  const [widths, setWidths] = useState<ReadonlyMap<number, number>>(() => new Map());
  const rows = state.document.rows;
  const header = state.view.header;
  const width = Math.max(1, columnCount(rows));
  const columns = useMemo(() => gridColumns(rows, header, width, widths), [rows, header, width, widths]);
  const rowCount = visibleRowCount(state);
  const [frameWidth, setFrameWidth] = useState(0);
  const measureFrame = useCallback((node: HTMLDivElement | null) => {
    if (!node) return undefined;
    const observer = new ResizeObserver(([entry]) => setFrameWidth(entry?.contentRect.width ?? 0));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const contentWidth = columns.reduce((total, column) => total + column.width, markerWidth(rowCount));
  // A short table ends at its last row, rather than ruling empty lines to the bottom of the pane.
  const contentHeight = HEADER_HEIGHT + (rowCount + (editable ? 1 : 0)) * ROW_HEIGHT + 1
    + (frameWidth > 0 && contentWidth > frameWidth ? scrollbarThickness() : 0);
  const reorderRows = editable && showsFileOrder(state.view);

  const getCellContent = useCallback(
    ([column, row]: Item): GridCell => {
      const index = fileRowIndex(state, row);
      const value = index === undefined ? "" : (state.document.rows[index]?.cells[column] ?? "");
      return {
        kind: GridCellKind.Text,
        data: value,
        // Line breaks inside a cell show as spaces in the grid; the editor shows the real text.
        displayData: value.replace(/\r\n|\r|\n/g, " "),
        allowOverlay: true,
        readonly: !editable,
        contentAlign: columns[column]?.numeric ? "right" : undefined,
      };
    },
    [state, editable, columns],
  );

  const editCells = (items: readonly EditListItem[]): boolean => {
    const edits: CellEdit[] = [];
    for (const { location: [column, row], value } of items) {
      if (value.kind !== GridCellKind.Text) continue;
      edits.push({ row: fileRowForEdit(state, row), column, value: value.data });
    }
    dispatch({ type: "set-cells", edits });
    return true;
  };

  const paste = ([column, row]: Item, values: readonly (readonly string[])[]): boolean => {
    const edits: CellEdit[] = [];
    values.forEach((line, rowOffset) => {
      const fileRow = fileRowForEdit(state, row + rowOffset);
      line.forEach((value, columnOffset) => edits.push({ row: fileRow, column: column + columnOffset, value }));
    });
    dispatch({ type: "set-cells", edits });
    // The reducer has applied the paste, including any rows it added.
    return false;
  };

  // Glide aligns only cells, so number columns draw their title on the right to match.
  const drawHeader: DrawHeaderCallback = (args, drawContent) => {
    const { ctx, rect, theme, column, isSelected } = args;
    if (!columns[args.columnIndex]?.numeric) {
      drawContent();
      return;
    }
    ctx.save();
    ctx.font = `${theme.headerFontStyle} ${theme.fontFamily}`;
    const room = rect.width - theme.cellHorizontalPadding * 2;
    if (ctx.measureText(column.title).width > room) {
      ctx.restore();
      drawContent();
      return;
    }
    ctx.fillStyle = isSelected ? theme.textHeaderSelected : theme.textHeader;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const middle = rect.y + rect.height / 2 + middleBias(ctx);
    ctx.fillText(column.title, rect.x + rect.width - theme.cellHorizontalPadding, middle);
    ctx.restore();
  };

  const selectForMenu = (next: GridSelection, inSelection: boolean): void => {
    if (!inSelection) onSelectionChange(next);
  };

  return (
    <div
      ref={measureFrame}
      className="canvas-table-grid"
      role="region"
      aria-label={label}
      style={{ maxHeight: contentHeight }}
    >
      <DataEditor
        ref={gridRef}
        width="100%"
        height="100%"
        theme={theme}
        columns={columns}
        rows={rowCount}
        rowHeight={ROW_HEIGHT}
        headerHeight={HEADER_HEIGHT}
        getCellContent={getCellContent}
        drawHeader={drawHeader}
        getRowThemeOverride={stripeRow}
        getCellsForSelection
        gridSelection={selection}
        onGridSelectionChange={onSelectionChange}
        rowMarkers={{ kind: "clickable-number", width: markerWidth(rowCount) }}
        smoothScrollX
        smoothScrollY
        minColumnWidth={MIN_COLUMN_WIDTH}
        maxColumnWidth={1_200}
        keybindings={{ search: false, paste: editable, cut: editable, delete: editable }}
        onColumnResize={(column, size) => {
          const index = Number(column.id);
          if (Number.isInteger(index)) setWidths((current) => new Map(current).set(index, size));
        }}
        onCellsEdited={editable ? editCells : undefined}
        onPaste={editable ? paste : false}
        onDelete={editable ? () => true : undefined}
        trailingRowOptions={editable ? { hint: "New row", sticky: false, tint: true } : undefined}
        onRowAppended={
          editable
            ? () => {
              dispatch({ type: "insert-rows", at: rows.length, count: 1, position: rowCount });
            }
            : undefined
        }
        onColumnMoved={editable ? (from, to) => dispatch({ type: "move-column", from, to }) : undefined}
        onRowMoved={
          reorderRows
            ? (from, to) => {
              const source = fileRowIndex(state, from);
              const target = fileRowIndex(state, to);
              if (source !== undefined && target !== undefined) dispatch({ type: "move-row", from: source, to: target });
            }
            : undefined
        }
        onCellContextMenu={([column, row]) => {
          onMenuTarget("cell");
          const range = selection.current?.range;
          const inRange = range !== undefined
            && column >= range.x && column < range.x + range.width
            && row >= range.y && row < range.y + range.height;
          selectForMenu(cellSelection(column, row), inRange || selection.rows.hasIndex(row));
        }}
        onHeaderContextMenu={(column) => {
          onMenuTarget("column");
          selectForMenu(columnSelection(column), selection.columns.hasIndex(column));
        }}
      />
    </div>
  );
}

type TableColumn = GridColumn & {
  readonly width: number;
  /** Every sampled value is a number, so the column lines up on the right like a spreadsheet's. */
  readonly numeric: boolean;
};

function gridColumns(
  rows: readonly TableRow[],
  header: boolean,
  width: number,
  widths: ReadonlyMap<number, number>,
): TableColumn[] {
  const names = header ? rows[0]?.cells : undefined;
  const sample = rows.slice(header ? 1 : 0, (header ? 1 : 0) + WIDTH_SAMPLE_ROWS);
  return Array.from({ length: width }, (_value, column) => {
    const name = names?.[column]?.trim() ? (names[column] ?? "") : columnLetter(column);
    return {
      id: String(column),
      title: name,
      width: widths.get(column) ?? estimateWidth(name, sample, column),
      numeric: numericColumn(sample, column),
    };
  });
}

function estimateWidth(title: string, rows: readonly TableRow[], column: number): number {
  // Header text is bold, so it counts a little wider than cell text.
  let longest = title.length * 1.1 + 2;
  for (const row of rows) {
    const length = row.cells[column]?.length ?? 0;
    if (length > longest) longest = length;
  }
  // Round so a column does not shift width with every character typed into it.
  const estimate = Math.ceil((longest * 7.2 + 24) / 16) * 16;
  return Math.max(column === 0 ? FIRST_COLUMN_MIN_WIDTH : MIN_COLUMN_WIDTH + 8, Math.min(MAX_ESTIMATED_WIDTH, estimate));
}

const NUMBER = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:[eE][-+]?\d+)?%?$/u;

function numericColumn(rows: readonly TableRow[], column: number): boolean {
  let numbers = 0;
  for (const row of rows) {
    const value = row.cells[column]?.trim() ?? "";
    if (value === "") continue;
    if (!/\d/u.test(value) || !NUMBER.test(value)) return false;
    numbers += 1;
  }
  return numbers > 0;
}

/** Room a horizontal scrollbar takes under the last row; none where scrollbars overlay content. */
let measuredScrollbar: number | undefined;
function scrollbarThickness(): number {
  if (measuredScrollbar !== undefined) return measuredScrollbar;
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:-200px;width:100px;height:100px;overflow:scroll";
  document.body.append(probe);
  measuredScrollbar = probe.offsetHeight - probe.clientHeight;
  probe.remove();
  return measuredScrollbar;
}

const biases = new Map<string, number>();
/** The offset Glide adds to centre capital letters, so a title drawn here lines up with its own. */
function middleBias(ctx: CanvasRenderingContext2D): number {
  const known = biases.get(ctx.font);
  if (known !== undefined) return known;
  const sample = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  ctx.textBaseline = "alphabetic";
  const alphabetic = ctx.measureText(sample);
  ctx.textBaseline = "middle";
  const middle = ctx.measureText(sample);
  const bias = -(middle.actualBoundingBoxDescent - alphabetic.actualBoundingBoxDescent) + alphabetic.actualBoundingBoxAscent / 2;
  biases.set(ctx.font, bias);
  return bias;
}

function markerWidth(rows: number): number {
  return Math.max(36, String(rows).length * 8 + 20);
}
