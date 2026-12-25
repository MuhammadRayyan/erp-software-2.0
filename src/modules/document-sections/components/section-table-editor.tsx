"use client";

import * as React from "react";
import { AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DragGrip } from "@/components/drag-grip";
import { moveItem } from "@/components/reorder-list-model";
import { SmoothOrder } from "@/components/smooth-order";
import { useDragReorder } from "@/components/use-drag-reorder";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { SECTION_LIMITS, TOTAL_LABEL, parsePastedGrid, resolveColumnWidths, tableTotalRow, type ColumnAlign, type TableColumn, type TableRow, type TableSection } from "../sections";
import { newSectionId } from "../section-ids";

const alignClass = (align: ColumnAlign) => (align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left");

export function newTableRow(columnCount: number): TableRow {
  return { id: newSectionId(), cells: Array.from({ length: columnCount }, () => "") };
}

export function newTableColumn(): TableColumn {
  return { id: newSectionId(), label: "", width: null, align: "left" };
}

function CellInput({
  value,
  onChange,
  onKeyDown,
  onPaste,
  ariaLabel,
  align,
  cell,
}: {
  value: string;
  onChange: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (event: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  ariaLabel: string;
  align: ColumnAlign;
  cell: string;
}) {
  return (
    <textarea
      data-cell={cell}
      aria-label={ariaLabel}
      value={value}
      rows={Math.max(1, value.split("\n").length)}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      maxLength={SECTION_LIMITS.cell}
      className={cn(
        "block w-full resize-none rounded-[5px] border border-transparent bg-transparent px-2 py-1.5 text-[13px] leading-5 text-foreground outline-none [field-sizing:content] hover:border-border focus:border-ring focus:bg-surface-raised",
        alignClass(align),
      )}
    />
  );
}

/**
 * A small Word-like table: type the column names in the header, "+" on the
 * right adds a column, "Add row" adds a row, and pasting cells from Excel or
 * Word fills it. Drag a column's right edge to change its width.
 */
export function SectionTableEditor({ table, onChange }: { table: TableSection; onChange: (next: TableSection) => void }) {
  const gridRef = React.useRef<HTMLDivElement>(null);
  const tableRef = React.useRef(table);
  tableRef.current = table;
  const update = (patch: Partial<TableSection>) => onChange({ ...tableRef.current, ...patch });
  const rowsRef = React.useRef<HTMLDivElement>(null);
  const arrangeRows = (ids: string[]) => update({ rows: ids.map((id) => tableRef.current.rows.find((row) => row.id === id)!) });
  const { gripProps } = useDragReorder({ container: rowsRef, onReorder: arrangeRows });

  const widths = resolveColumnWidths(table);
  const template = [
    table.numberRows ? "2.25rem" : null,
    ...widths.columns.map((width) => `minmax(0, ${Math.max(width, 0.5)}fr)`),
    "3.25rem",
  ]
    .filter(Boolean)
    .join(" ");
  const totals = table.totalRow ? tableTotalRow(table) : null;
  const columnName = (index: number) => table.columns[index]?.label.trim() || `Column ${index + 1}`;

  function focusCell(row: number, column: number) {
    requestAnimationFrame(() => {
      const target = gridRef.current?.querySelector<HTMLTextAreaElement | HTMLInputElement>(`[data-cell="${row}:${column}"]`);
      target?.focus();
    });
  }

  function setCell(rowIndex: number, columnIndex: number, value: string) {
    const rows = tableRef.current.rows.map((row, index) =>
      index === rowIndex ? { ...row, cells: row.cells.map((cell, c) => (c === columnIndex ? value : cell)) } : row,
    );
    update({ rows });
  }

  function setColumn(index: number, patch: Partial<TableColumn>) {
    update({ columns: tableRef.current.columns.map((column, c) => (c === index ? { ...column, ...patch } : column)) });
  }

  function addColumn() {
    const current = tableRef.current;
    if (current.columns.length >= SECTION_LIMITS.columns) {
      toast.error(`A table can have up to ${SECTION_LIMITS.columns} columns.`);
      return;
    }
    update({ columns: [...current.columns, newTableColumn()], rows: current.rows.map((row) => ({ ...row, cells: [...row.cells, ""] })) });
    focusCell(-1, current.columns.length);
  }

  function removeColumn(index: number) {
    const current = tableRef.current;
    if (current.columns.length <= 1) return;
    update({
      columns: current.columns.filter((_, c) => c !== index),
      rows: current.rows.map((row) => ({ ...row, cells: row.cells.filter((_, c) => c !== index) })),
    });
  }

  function moveColumn(index: number, direction: -1 | 1) {
    const current = tableRef.current;
    const target = index + direction;
    if (target < 0 || target >= current.columns.length) return;
    const swap = <T,>(items: T[]) => {
      const next = [...items];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    };
    update({ columns: swap(current.columns), rows: current.rows.map((row) => ({ ...row, cells: swap(row.cells) })) });
  }

  function addRow(at?: number) {
    const current = tableRef.current;
    if (current.rows.length >= SECTION_LIMITS.rows) {
      toast.error(`A table can have up to ${SECTION_LIMITS.rows} rows.`);
      return null;
    }
    const index = at ?? current.rows.length;
    const rows = [...current.rows];
    rows.splice(index, 0, newTableRow(current.columns.length));
    update({ rows });
    return index;
  }

  function removeRow(index: number) {
    update({ rows: tableRef.current.rows.filter((_, r) => r !== index) });
  }

  function moveRow(index: number, direction: -1 | 1) {
    const ids = tableRef.current.rows.map((row) => row.id);
    arrangeRows(moveItem(ids, ids[index], index + direction));
  }

  /** Pasted cells fill the table from the cell pasted into, adding rows and columns as needed. */
  function pasteGrid(startRow: number, startColumn: number, text: string): boolean {
    const grid = parsePastedGrid(text);
    if (grid.length <= 1 && (grid[0]?.length ?? 0) <= 1) return false;
    const current = tableRef.current;
    let headers: string[] | null = null;
    let body = grid;
    let rowStart = startRow;
    if (startRow < 0) {
      // Pasted into the header: the first pasted row names the columns.
      headers = grid[0];
      body = grid.slice(1);
      rowStart = 0;
    }
    const width = Math.max(...grid.map((cells) => cells.length));
    const columnCount = Math.min(SECTION_LIMITS.columns, Math.max(current.columns.length, startColumn + width));
    const columns = [...current.columns];
    while (columns.length < columnCount) columns.push(newTableColumn());
    if (headers) headers.forEach((label, offset) => {
      const index = startColumn + offset;
      if (index < columnCount) columns[index] = { ...columns[index], label: label.slice(0, SECTION_LIMITS.title) };
    });
    const rowCount = Math.min(SECTION_LIMITS.rows, Math.max(current.rows.length, rowStart + body.length));
    const rows = current.rows.map((row) => ({ ...row, cells: [...row.cells, ...Array(columnCount - row.cells.length).fill("")] }));
    while (rows.length < rowCount) rows.push(newTableRow(columnCount));
    body.forEach((cells, offset) => {
      const rowIndex = rowStart + offset;
      if (rowIndex >= rowCount) return;
      cells.forEach((value, c) => {
        const columnIndex = startColumn + c;
        if (columnIndex < columnCount) rows[rowIndex].cells[columnIndex] = value.slice(0, SECTION_LIMITS.cell);
      });
    });
    if (grid.length - (headers ? 1 : 0) + rowStart > SECTION_LIMITS.rows || startColumn + width > SECTION_LIMITS.columns) {
      toast.error(`Only the first ${SECTION_LIMITS.rows} rows and ${SECTION_LIMITS.columns} columns were pasted.`);
    }
    update({ columns, rows });
    return true;
  }

  function handlePaste(row: number, column: number) {
    return (event: React.ClipboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      const text = event.clipboardData.getData("text/plain");
      // Cells copied from Excel or a Word table are tab-separated (a single
      // Excel column ends with a line break); other text stays in the cell.
      const isGrid = text.includes("\t") || (/\n$/.test(text) && text.trim().includes("\n"));
      if (isGrid && pasteGrid(row, column, text)) event.preventDefault();
    };
  }

  function handleCellKeyDown(row: number, column: number) {
    return (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key !== "Enter" || event.shiftKey || event.altKey || event.nativeEvent.isComposing) return;
      event.preventDefault();
      if (row + 1 < tableRef.current.rows.length) {
        focusCell(row + 1, column);
      } else if (addRow() !== null) {
        focusCell(row + 1, column);
      }
    };
  }

  // Dragging a column's right edge moves width between it and the next column.
  function startResize(index: number, event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const header = gridRef.current?.querySelector<HTMLElement>("[data-header-row]");
    const cells = header ? Array.from(header.querySelectorAll<HTMLElement>("[data-column-cell]")) : [];
    const contentPx = cells.reduce((sum, cell) => sum + cell.getBoundingClientRect().width, 0);
    if (!contentPx) return;
    const start = resolveColumnWidths(tableRef.current).columns;
    const share = start.reduce((sum, width) => sum + width, 0);
    const pair = start[index] + start[index + 1];
    // Never below the 3% a saved width may have.
    const minimum = Math.max(3, Math.min(6, pair / 2));
    if (pair < minimum * 2) return;
    const startX = event.clientX;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const onMove = (move: PointerEvent) => {
      const delta = ((move.clientX - startX) / contentPx) * share;
      const left = Math.min(pair - minimum, Math.max(minimum, start[index] + delta));
      const columns = tableRef.current.columns.map((column, c) =>
        c === index ? { ...column, width: Math.round(left * 10) / 10 } : c === index + 1 ? { ...column, width: Math.round((pair - left) * 10) / 10 } : column,
      );
      onChange({ ...tableRef.current, columns });
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  }

  return (
    <div className="space-y-2">
      <div ref={gridRef} role="table" aria-label="Section table" className="overflow-x-auto rounded-lg border border-border/80 bg-surface shadow-xs">
        <div className="min-w-[28rem]">
          <div
            role="row"
            data-header-row
            className="grid border-b border-border/80 bg-surface-muted/60"
            style={{ gridTemplateColumns: template }}
          >
            {table.numberRows ? (
              <div role="columnheader" className="flex items-center justify-center text-[11px] font-semibold text-muted-foreground">#</div>
            ) : null}
            {table.columns.map((column, index) => (
              <div key={column.id} role="columnheader" data-column-cell className="group/col relative min-w-0 px-1 py-1">
                <input
                  data-cell={`-1:${index}`}
                  aria-label={`Column ${index + 1} name`}
                  value={column.label}
                  maxLength={SECTION_LIMITS.title}
                  onChange={(event) => setColumn(index, { label: event.target.value })}
                  onPaste={handlePaste(-1, index)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (tableRef.current.rows.length) focusCell(0, index);
                    }
                  }}
                  className={cn(
                    "h-8 w-full min-w-0 rounded-[5px] border border-transparent bg-transparent pl-2 pr-7 text-xs font-semibold text-foreground outline-none hover:border-border focus:border-ring focus:bg-surface-raised",
                    alignClass(column.align),
                  )}
                />
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label={`${columnName(index)} options`}
                    className="absolute right-2 top-2 inline-flex size-6 items-center justify-center rounded-[5px] text-muted-foreground opacity-0 transition-opacity hover:bg-surface-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/col:opacity-100 data-[state=open]:opacity-100"
                  >
                    <ChevronDown className="size-3.5" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <div className="flex items-center gap-1 px-1 py-1" role="group" aria-label="Alignment">
                      {(["left", "center", "right"] as const).map((align) => {
                        const Icon = align === "left" ? AlignLeft : align === "center" ? AlignCenter : AlignRight;
                        return (
                          <DropdownMenuItem
                            key={align}
                            aria-label={`Align ${align}`}
                            onSelect={() => setColumn(index, { align })}
                            className={cn("h-7 flex-1 justify-center px-0", column.align === align && "bg-accent text-accent-foreground")}
                          >
                            <Icon className="size-4" />
                          </DropdownMenuItem>
                        );
                      })}
                    </div>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={index === 0} onSelect={() => moveColumn(index, -1)}>
                      <ArrowLeft className="size-4" /> Move left
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={index === table.columns.length - 1} onSelect={() => moveColumn(index, 1)}>
                      <ArrowRight className="size-4" /> Move right
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={table.columns.length <= 1} onSelect={() => removeColumn(index)} className="text-danger focus:text-danger">
                      <Trash2 className="size-4" /> Delete column
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                {index < table.columns.length - 1 ? (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Resize ${columnName(index)}`}
                    onPointerDown={(event) => startResize(index, event)}
                    className="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize touch-none after:absolute after:inset-y-1.5 after:left-1/2 after:w-px after:bg-border hover:after:w-0.5 hover:after:bg-primary"
                  />
                ) : null}
              </div>
            ))}
            <div className="flex items-start justify-center pt-1">
              <button
                type="button"
                onClick={addColumn}
                aria-label="Add column"
                title="Add column"
                className="inline-flex size-7 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Plus className="size-4" />
              </button>
            </div>
          </div>

          <div ref={rowsRef} role="rowgroup">
          <SmoothOrder container={rowsRef} order={table.rows.map((row) => row.id).join("|")}>
          {table.rows.map((row, rowIndex) => (
            <div key={row.id} data-reorder-id={row.id} role="row" className="group/row grid border-b border-border/50 last:border-b-0" style={{ gridTemplateColumns: template }}>
              {table.numberRows ? (
                <div role="cell" className="pt-2 text-center text-xs tabular-nums text-muted-foreground">{rowIndex + 1}</div>
              ) : null}
              {table.columns.map((column, columnIndex) => (
                <div key={column.id} role="cell" className="min-w-0 px-1 py-0.5">
                  <CellInput
                    cell={`${rowIndex}:${columnIndex}`}
                    ariaLabel={`Row ${rowIndex + 1}, ${columnName(columnIndex)}`}
                    value={row.cells[columnIndex] ?? ""}
                    align={column.align}
                    onChange={(value) => setCell(rowIndex, columnIndex, value)}
                    onKeyDown={handleCellKeyDown(rowIndex, columnIndex)}
                    onPaste={handlePaste(rowIndex, columnIndex)}
                  />
                </div>
              ))}
              <div className="flex items-start justify-center pt-1">
                <DragGrip {...gripProps(row.id)} className="opacity-0 transition-opacity group-hover/row:opacity-100 [@media(hover:none)]:opacity-100" />
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label={`Row ${rowIndex + 1} options`}
                    className="inline-flex size-6 items-center justify-center rounded-[5px] text-muted-foreground opacity-0 transition-opacity hover:bg-surface-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/row:opacity-100 data-[state=open]:opacity-100"
                  >
                    <MoreHorizontal className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuItem onSelect={() => addRow(rowIndex)}>
                      <Plus className="size-4" /> Insert row above
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => addRow(rowIndex + 1)}>
                      <Plus className="size-4" /> Insert row below
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={rowIndex === 0} onSelect={() => moveRow(rowIndex, -1)}>
                      <ArrowUp className="size-4" /> Move up
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={rowIndex === table.rows.length - 1} onSelect={() => moveRow(rowIndex, 1)}>
                      <ArrowDown className="size-4" /> Move down
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => removeRow(rowIndex)} className="text-danger focus:text-danger">
                      <Trash2 className="size-4" /> Delete row
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          ))}
          </SmoothOrder>
          </div>

          {totals ? (
            <div role="row" aria-label="Total row" className="grid border-t border-border/80 bg-surface-muted/40 text-[13px] font-semibold" style={{ gridTemplateColumns: template }}>
              {table.numberRows ? <div role="cell" className="px-1 py-2 text-center text-xs">{totals.label === "number" ? TOTAL_LABEL : ""}</div> : null}
              {table.columns.map((column, columnIndex) => (
                <div key={column.id} role="cell" className={cn("min-w-0 px-3 py-2 tabular-nums", alignClass(column.align))}>
                  {totals.label === columnIndex ? TOTAL_LABEL : totals.cells[columnIndex]}
                </div>
              ))}
              <div />
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <button
          type="button"
          className="dashed-add-button !h-8 !w-auto flex-1"
          onClick={() => {
            const index = addRow();
            if (index !== null) focusCell(index, 0);
          }}
        >
          <Plus className="size-4" /> Add row
        </button>
        <CheckboxField className="text-[13px]" checked={table.numberRows} onCheckedChange={(checked) => update({ numberRows: checked === true })} label="Number rows" />
        <CheckboxField className="text-[13px]" checked={table.totalRow} onCheckedChange={(checked) => update({ totalRow: checked === true })} label="Total row" />
      </div>
    </div>
  );
}
