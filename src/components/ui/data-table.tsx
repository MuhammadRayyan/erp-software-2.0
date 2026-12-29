"use client";

import type { MouseEvent, ReactNode } from "react";
import { useRouter } from "next/navigation";
import { flexRender } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronsUpDown, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SmoothRows } from "@/components/smooth-order";
import { cn } from "@/lib/cn";
import { useMayOpen } from "@/components/permissions-provider";

/** Outer bordered card wrapping `<DataTable framed={false} />`, `<TableTotalsBar />`, and `<ListPagination />`. */
export function ListTableCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-hidden rounded-[8px] border border-border bg-surface-raised", className)}>
      {children}
    </div>
  );
}

const INTERACTIVE_CLICK_SELECTOR =
  'a, button, input, select, textarea, label, [role="checkbox"], [role="menuitem"], [role="button"], [data-no-row-click]';

/**
 * True when a click on a clickable row should open the row: a plain left click
 * on the row itself, not on a control inside it, not inside a portal (menus,
 * dialogs) and not the end of a text selection. Hand-built tables with
 * clickable rows use this so they behave like `DataTable`.
 */
export function isRowOpenClick(event: MouseEvent<HTMLElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.altKey) return false;
  if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return false;
  const selectedText = window.getSelection()?.toString();
  if (selectedText && selectedText.length > 0) return false;
  if (event.target instanceof Element && event.target.closest(INTERACTIVE_CLICK_SELECTOR)) return false;
  return true;
}

/** The records' own ids, so a row stays the same row wherever sorting puts it (the table's default is its place). */
function rowKeys(rows: any[]): string[] {
  const ids = rows.map((row) => String(row.original?.id ?? row.id));
  return new Set(ids).size === ids.length ? ids : rows.map((row) => row.id);
}

/** What a list's columns say about themselves in `meta` (the chooser reads more: ColumnChooserMeta). */
type ColumnMeta = {
  className?: string;
  /** An amount or a count: right aligned, never cut. */
  numeric?: boolean;
  /** Text that may take as many lines as it needs. */
  wrap?: boolean;
  /**
   * Who or what the row is about. One rule for all lists: at least 180 and at
   * most 320 px wide, two lines, then dots, so a long name never pushes the
   * figures out. A list with a name column shows each row as two lines on a phone.
   */
  name?: boolean;
  /** A small line under the name that must not be cut away with a long one, such as the bank's reference; nothing when empty. */
  under?: (original: any) => string | null | undefined;
  /** Its place in the two lines of a phone, when it is not the one `phonePlaces` picks; "wide": a line of its own under them; `false`: not there. */
  phone?: "amount" | "status" | "detail" | "detail2" | "wide" | false;
};

const metaOf = (column: any) => (column.columnDef.meta ?? {}) as ColumnMeta;

/**
 * On a phone a row reads: name and amount; under them the first column (the
 * number), the date and the status; ticks and menu at the edges. The other
 * columns are left out there, they are on the record.
 */
function phonePlaces(columns: any[]): Record<string, string> | null {
  if (!columns.some((column) => metaOf(column).name)) return null;
  const places: Record<string, string> = {};
  const taken = new Set<string>();
  const give = (place: string, column: any) => {
    if (!column || taken.has(place)) return;
    places[column.id] = place;
    taken.add(place);
  };
  const header = (column: any) => (typeof column.columnDef.header === "string" ? column.columnDef.header : "");
  for (const column of columns) {
    const { phone, name } = metaOf(column);
    if (column.id === "select" || (column.id === "actions" && !phone)) give(column.id, column);
    else if (name) give("name", column);
    else if (phone) give(phone, column);
  }
  const free = columns.filter((column) => !places[column.id] && metaOf(column).phone !== false);
  give("amount", free.find((column) => metaOf(column).numeric));
  give("status", free.find((column) => /status/i.test(column.id) || /^status$/i.test(header(column))));
  give("detail", free.find((column) => !places[column.id] && !metaOf(column).numeric));
  give("detail2", free.find((column) => !places[column.id] && /date|month/i.test(`${column.id} ${header(column)}`)));
  return places;
}

function cellClasses(column: any, pinned: boolean) {
  const meta = metaOf(column);
  return cn(
    meta.numeric && "col-numeric whitespace-nowrap",
    meta.name ? "col-name" : meta.wrap ? "col-wrap" : "truncate",
    pinned && "sticky-col",
    column.id === "actions" && "col-actions",
    meta.className,
  );
}

interface DataTableProps {
  table: any;
  minWidth?: string;
  density?: "compact" | "default" | "comfortable";
  pinFirstColumn?: boolean;
  maxHeight?: string;
  framed?: boolean;
  noResultsMessage?: string;
  noResultsSubtext?: string;
  onClearFilters?: () => void;
  getRowHref?: (original: any) => string | undefined;
  onRowClick?: (original: any) => void;
}

export function DataTable({
  table,
  minWidth = "min-w-table-lg",
  density,
  pinFirstColumn = false,
  maxHeight,
  framed = true,
  noResultsMessage = "No results found",
  noResultsSubtext = "Try adjusting your filters.",
  onClearFilters,
  getRowHref: rowAddress,
  onRowClick,
}: DataTableProps) {
  const router = useRouter();
  // A row leads only where this person may go, like the links in it.
  const mayOpen = useMayOpen();
  const getRowHref = rowAddress && ((original: any) => {
    const href = rowAddress(original);
    return mayOpen(href) ? href : undefined;
  });
  const rows = table.getRowModel().rows;
  const keys = rowKeys(rows);

  if (rows.length === 0) {
    return (
      <div
        className={
          framed
            ? "rounded-lg border border-border bg-surface-raised py-12 px-4 text-center"
            : "bg-surface-raised py-12 px-4 text-center"
        }
      >
        <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-full bg-surface-muted text-muted-foreground">
          <Search className="size-5" />
        </div>
        <p className="font-semibold text-sm text-foreground">{noResultsMessage}</p>
        <p className="mt-1 text-xs text-muted-foreground max-w-sm mx-auto">{noResultsSubtext}</p>
        {onClearFilters && (
          <Button press={false}
            type="button"
            size="sm"
            onClick={onClearFilters}
            className="mt-4"
          >
            Clear filters
          </Button>
        )}
      </div>
    );
  }

  function handleRowActivate(event: MouseEvent<HTMLTableRowElement>, original: any) {
    if (!getRowHref && !onRowClick) return;
    if (!isRowOpenClick(event)) return;

    if (getRowHref) {
      const href = getRowHref(original);
      if (!href) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey) {
        window.open(href, "_blank", "noopener,noreferrer");
        return;
      }
      router.push(href);
      return;
    }

    onRowClick?.(original);
  }

  function handleRowAuxClick(event: MouseEvent<HTMLTableRowElement>, original: any) {
    if (!getRowHref || event.button !== 1 || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_CLICK_SELECTOR)) return;
    const href = getRowHref(original);
    if (!href) return;
    event.preventDefault();
    window.open(href, "_blank", "noopener,noreferrer");
  }

  const places = phonePlaces(table.getVisibleLeafColumns());

  return (
    <div
      className={framed ? "data-panel" : "table-scroll overflow-x-auto overflow-y-auto"}
      style={{ ...(maxHeight ? (framed ? { "--table-max-height": maxHeight } : { maxHeight }) as any : {}) }}
    >
      <table className={cn("data-table", minWidth, places && "phone-rows")} data-density={density}>
        <thead>
          {table.getHeaderGroups().map((headerGroup: any) => (
            <tr key={headerGroup.id}>
              {headerGroup.headers.map((header: any, index: number) => {
                const isSorted = header.column.getIsSorted();
                const canSort = header.column.getCanSort();
                const meta = metaOf(header.column);
                const classes = cellClasses(header.column, pinFirstColumn && index === 0);

                const ariaSort = canSort
                  ? isSorted === "asc"
                    ? "ascending"
                    : isSorted === "desc"
                      ? "descending"
                      : "none"
                  : undefined;

                const headerContent = header.isPlaceholder
                  ? null
                  : flexRender(header.column.columnDef.header, header.getContext());

                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={ariaSort}
                    className={cn(classes, "select-none group/th")}
                  >
                    {canSort ? (
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        className={cn(
                          "inline-flex w-full items-center gap-1.5 rounded-sm py-1 text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          // The arrow on the left, so the heading ends where its numbers do.
                          meta.numeric && "flex-row-reverse text-right",
                        )}
                      >
                        {headerContent}
                        {isSorted === "asc" ? (
                          <ArrowUp className="size-3 text-primary shrink-0" aria-hidden="true" />
                        ) : isSorted === "desc" ? (
                          <ArrowDown className="size-3 text-primary shrink-0" aria-hidden="true" />
                        ) : (
                          <ChevronsUpDown
                            className="size-3 text-muted-foreground/40 opacity-0 group-hover/th:opacity-100 group-focus-within/th:opacity-100 transition-opacity shrink-0"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    ) : (
                      <div className={cn("flex items-center gap-1.5", meta.numeric && "justify-end")}>
                        {headerContent}
                      </div>
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <SmoothRows order={keys.join("|")}>
          {rows.map((row: any, rowIndex: number) => {
            const rowHref = getRowHref ? getRowHref(row.original) : undefined;
            const isClickable = Boolean(rowHref || onRowClick);
            return (
              <tr
                key={keys[rowIndex]}
                onClick={isClickable ? (event) => handleRowActivate(event, row.original) : undefined}
                onAuxClick={rowHref ? (event) => handleRowAuxClick(event, row.original) : undefined}
                className={cn("group", isClickable && "cursor-pointer")}
              >
                {row.getVisibleCells().map((cell: any, index: number) => {
                  const content = flexRender(cell.column.columnDef.cell, cell.getContext());
                  const { name, under } = metaOf(cell.column);
                  const value = name ? cell.getValue() : undefined;
                  const underneath = under?.(row.original);
                  return (
                    <td key={cell.id} className={cellClasses(cell.column, pinFirstColumn && index === 0)} data-place={places?.[cell.column.id]} title={typeof value === "string" ? value : undefined}>
                      {name ? <div className="line-clamp-2">{content}</div> : content}
                      {underneath && <div className="truncate text-xs font-normal text-muted-foreground" title={underneath}>{underneath}</div>}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </SmoothRows>
      </table>
    </div>
  );
}
