import type { GridSelection } from "@glideapps/glide-data-grid";
import { ArrowDownAZ, ArrowDownZA, ChevronDown, Columns3, ListFilter, Redo2, Rows3, Square, SquareCheck, Undo2, X } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../../components/ui/context-menu.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.js";
import { Input } from "../../components/ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import { Toggle } from "../../components/ui/toggle.js";
import { commandAvailable, type TableCommand } from "./table-commands.js";
import {
  canRedo,
  canUndo,
  columnCount,
  columnLetter,
  visibleRowCount,
  type TableAction,
  type TableEditorState,
} from "./table-model.js";

interface CommandItem {
  readonly command: TableCommand;
  readonly label: string;
  readonly destructive?: boolean;
}

const ROW_ITEMS: readonly (CommandItem | "separator")[] = [
  { command: "insert-row-above", label: "Insert row above" },
  { command: "insert-row-below", label: "Insert row below" },
  "separator",
  { command: "move-row-up", label: "Move row up" },
  { command: "move-row-down", label: "Move row down" },
  "separator",
  { command: "delete-rows", label: "Delete rows", destructive: true },
];

const COLUMN_ITEMS: readonly (CommandItem | "separator")[] = [
  { command: "insert-column-left", label: "Insert column left" },
  { command: "insert-column-right", label: "Insert column right" },
  "separator",
  { command: "move-column-left", label: "Move column left" },
  { command: "move-column-right", label: "Move column right" },
  "separator",
  { command: "sort-ascending", label: "Sort A to Z" },
  { command: "sort-descending", label: "Sort Z to A" },
  "separator",
  { command: "delete-columns", label: "Delete columns", destructive: true },
];

const VIEW_COLUMN_ITEMS: readonly (CommandItem | "separator")[] = [
  { command: "sort-ascending", label: "Sort A to Z" },
  { command: "sort-descending", label: "Sort Z to A" },
];

export interface TableCommands {
  readonly state: TableEditorState;
  readonly selection: GridSelection;
  readonly editable: boolean;
  readonly run: (command: TableCommand) => void;
}

/** Undo, row and column menus, the header switch, and the view-only sort and filter. */
export function TableToolbar({
  commands,
  dispatch,
  onRename,
}: {
  commands: TableCommands;
  dispatch: (action: TableAction) => void;
  onRename: () => void;
}) {
  const { state, editable } = commands;
  const { view } = state;
  const names = columnNames(state);
  const total = Math.max(0, state.document.rows.length - (view.header ? 1 : 0));
  const shown = visibleRowCount(state);
  const filterColumn = view.filter?.column;

  return (
    <div className="canvas-table-toolbar" role="toolbar" aria-label="Table">
      {editable ? (
        <>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Undo"
            title="Undo"
            disabled={!canUndo(state)}
            onClick={() => dispatch({ type: "undo" })}
          >
            <Undo2 aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Redo"
            title="Redo"
            disabled={!canRedo(state)}
            onClick={() => dispatch({ type: "redo" })}
          >
            <Redo2 aria-hidden="true" />
          </Button>
          <span className="canvas-table-toolbar-divider" aria-hidden="true" />
          <CommandMenu label="Rows" icon={<Rows3 aria-hidden="true" />} items={ROW_ITEMS} commands={commands} />
        </>
      ) : null}
      <CommandMenu
        label="Columns"
        icon={<Columns3 aria-hidden="true" />}
        items={editable ? COLUMN_ITEMS : VIEW_COLUMN_ITEMS}
        commands={commands}
        extra={
          editable && view.header ? (
            <DropdownMenuItem disabled={selectedColumn(commands.selection) === undefined} onClick={onRename}>
              Rename column…
            </DropdownMenuItem>
          ) : null
        }
      />
      <Toggle
        size="sm"
        className="canvas-table-header-toggle"
        pressed={view.header}
        onPressedChange={(header) => dispatch({ type: "set-header", header })}
        aria-label="Header row"
        title={view.header ? "Show the first row as data" : "Use the first row as column names"}
      >
        {view.header ? <SquareCheck aria-hidden="true" /> : <Square aria-hidden="true" />}
        <span>Header row</span>
      </Toggle>
      <span className="canvas-table-count" role="status" title={shown === total ? undefined : "Rows matching the filter"}>
        {shown === total ? `${formatCount(total)} ${total === 1 ? "row" : "rows"}` : `${formatCount(shown)} of ${formatCount(total)}`}
      </span>
      {view.sort ? (
        <span className="canvas-table-sort" role="status">
          {view.sort.direction === "ascending" ? <ArrowDownAZ aria-hidden="true" /> : <ArrowDownZA aria-hidden="true" />}
          <span className="min-w-0 truncate">
            Sorted by {names[view.sort.column] ?? columnLetter(view.sort.column)}
          </span>
          {editable ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              title="Reorder the rows in the file to match"
              onClick={() => dispatch({ type: "apply-sort" })}
            >
              Apply to file
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Clear sort"
            title="Clear sort"
            onClick={() => dispatch({ type: "set-sort", sort: undefined })}
          >
            <X aria-hidden="true" />
          </Button>
        </span>
      ) : null}
      <div className="canvas-table-filter">
        <ListFilter aria-hidden="true" />
        <Input
          type="search"
          aria-label="Filter rows"
          placeholder="Filter rows"
          value={view.filter?.text ?? ""}
          onChange={(event) =>
            dispatch({ type: "set-filter", filter: { column: filterColumn, text: event.target.value } })}
        />
        <Select
          value={filterColumn === undefined ? "any" : String(filterColumn)}
          onValueChange={(value) => {
            const column = value === "any" || value === null ? undefined : Number(value);
            dispatch({ type: "set-filter", filter: { column, text: view.filter?.text ?? "" } });
          }}
        >
          <SelectTrigger size="sm" aria-label="Filter column" className="canvas-table-filter-column">
            <SelectValue>{filterColumn === undefined ? "All columns" : (names[filterColumn] ?? columnLetter(filterColumn))}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="any">All columns</SelectItem>
            {names.map((name, column) => (
              <SelectItem key={column} value={String(column)}>{name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

/** Right-click menu for the grid: row and column commands for what was clicked. */
export function TableContextMenu({
  commands,
  target,
  onRename,
  children,
}: {
  commands: TableCommands;
  target: "cell" | "column";
  onRename: () => void;
  children: ReactNode;
}) {
  const { editable, state } = commands;
  const items = !editable
    ? VIEW_COLUMN_ITEMS
    : target === "column"
      ? COLUMN_ITEMS
      : [...ROW_ITEMS, "separator" as const, ...COLUMN_ITEMS.filter((item) => item === "separator" || !item.command.startsWith("move-"))];
  return (
    <ContextMenu>
      <ContextMenuTrigger className="canvas-table-grid-frame" render={<div />}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-48">
        {collapseSeparators(items).map((item, index) =>
          item === "separator" ? (
            <ContextMenuSeparator key={`separator-${index}`} />
          ) : (
            <ContextMenuItem
              key={item.command}
              variant={item.destructive ? "destructive" : "default"}
              disabled={!commandAvailable(state, commands.selection, item.command)}
              onClick={() => commands.run(item.command)}
            >
              {item.label}
            </ContextMenuItem>
          ))}
        {editable && state.view.header && target === "column" ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={onRename}>Rename column…</ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function CommandMenu({
  label,
  icon,
  items,
  commands,
  extra,
}: {
  label: string;
  icon: ReactNode;
  items: readonly (CommandItem | "separator")[];
  commands: TableCommands;
  extra?: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="sm" aria-label={label} title={label} />}>
        {icon}
        <span className="canvas-table-label">{label}</span>
        <ChevronDown aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-48">
        {items.map((item, index) =>
          item === "separator" ? (
            <DropdownMenuSeparator key={`separator-${index}`} />
          ) : (
            <DropdownMenuItem
              key={item.command}
              variant={item.destructive ? "destructive" : "default"}
              disabled={!commandAvailable(commands.state, commands.selection, item.command)}
              onClick={() => commands.run(item.command)}
            >
              {item.label}
            </DropdownMenuItem>
          ))}
        {extra ? (
          <>
            <DropdownMenuSeparator />
            {extra}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Column names as shown in the header: the header row's names, or letters. */
export function columnNames(state: TableEditorState): string[] {
  const width = Math.max(1, columnCount(state.document.rows));
  const header = state.view.header ? state.document.rows[0]?.cells : undefined;
  return Array.from({ length: width }, (_value, column) => {
    const name = header?.[column]?.trim();
    return name ? name : columnLetter(column);
  });
}

export function selectedColumn(selection: GridSelection): number | undefined {
  return selection.columns.first() ?? selection.current?.cell[0];
}

function collapseSeparators(items: readonly (CommandItem | "separator")[]): (CommandItem | "separator")[] {
  return items.filter((item, index) => item !== "separator" || (index > 0 && items[index - 1] !== "separator"));
}

function formatCount(count: number): string {
  return count.toLocaleString();
}
