import {
  flexRender, getCoreRowModel, getFilteredRowModel, getPaginationRowModel,
  getSortedRowModel, useReactTable, type ColumnDef,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useMemo, type ComponentProps, type ReactNode } from "react";

type DataColumn<T> = {
  key: keyof T & string;
  label?: string;
  render?: (row: T) => ReactNode;
};

type DataTableProps<T> = Pick<ComponentProps<"div">, "className" | "style" | "aria-label"> & {
  rows: readonly T[];
  columns: readonly DataColumn<T>[];
  pageSize?: number;
};

export function DataTable<T extends object>({ pageSize = 10, ...props }: DataTableProps<T>) {
  const size = Number.isSafeInteger(pageSize) && pageSize > 0 ? pageSize : 10;
  return <PagedTable key={size} {...props} pageSize={size} />;
}

function PagedTable<T extends object>({
  rows, columns, pageSize, "aria-label": label = "Data", ...layout
}: DataTableProps<T> & { pageSize: number }) {
  const data = useMemo(() => [...rows], [rows]);
  const definitions = useMemo(() => columns.map<ColumnDef<T>>(({ key, label, render }) => ({
    id: `field:${key}`,
    header: label ?? key,
    accessorFn: row => row[key] ?? undefined,
    cell: ({ row, getValue }) => render ? render(row.original) : String(getValue() ?? ""),
    sortUndefined: "last",
    sortDescFirst: false,
  })), [columns]);
  const table = useReactTable({
    data, columns: definitions,
    initialState: { pagination: { pageIndex: 0, pageSize } },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    // A missing value in the first row must not exclude the whole field from search.
    getColumnCanGlobalFilter: () => true,
    enableMultiSort: false,
  });
  const count = table.getRowCount();
  const first = table.getState().pagination.pageIndex * pageSize;
  const page = table.getRowModel().rows;

  return <div data-ui="stack" {...layout}>
    <div data-ui="row" className="justify-between">
      <input data-ui="field" type="search" placeholder="Filter rows" aria-label={`Filter ${label}`}
        onChange={event => table.setGlobalFilter(event.currentTarget.value)} />
      <span role="status" className="text-muted-foreground tabular-nums">
        {page.length ? `${first + 1}–${first + page.length} of ${count}` : "0 rows"}
      </span>
    </div>
    <div data-ui="scroll">
      <table data-ui="table" aria-label={label}>
        <thead><tr>{table.getFlatHeaders().map(header => {
          const { column } = header;
          const order = column.getIsSorted();
          const Icon = order === "asc" ? ArrowUp : order === "desc" ? ArrowDown : ArrowUpDown;
          return <th key={column.id} scope="col" aria-sort={order === "asc" ? "ascending" : order === "desc" ? "descending" : undefined}>
            <button type="button" data-ui="button" data-variant="ghost" className="px-1 whitespace-nowrap"
              onClick={column.getToggleSortingHandler()}>
              {flexRender(column.columnDef.header, header.getContext())} <Icon size={15} aria-hidden="true" />
            </button>
          </th>;
        })}</tr></thead>
        <tbody>{page.length ? page.map(row => <tr key={row.id}>
          {row.getVisibleCells().map(cell => <td key={cell.id}>
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </td>)}
        </tr>) : <tr><td colSpan={columns.length} className="text-muted-foreground">
          {rows.length ? "No matching rows" : "No rows"}
        </td></tr>}</tbody>
      </table>
    </div>
    {count > pageSize && <div data-ui="row" className="justify-end">
      <button type="button" data-ui="button" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}>Previous</button>
      <button type="button" data-ui="button" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>Next</button>
    </div>}
  </div>;
}
