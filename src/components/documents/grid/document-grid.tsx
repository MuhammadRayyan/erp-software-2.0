"use client";

import React, { useRef, useMemo, useCallback, useEffect, useState } from "react";
import type { UseFormRegister } from "react-hook-form";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Plus } from "lucide-react";
import { SmoothOrder } from "@/components/smooth-order";
import { useDragReorder } from "@/components/use-drag-reorder";
import { cn } from "@/lib/cn";
import type { DocumentLinePreview, DocumentLineTaxOption } from "../document-calculations";
import type { DocumentGridColumnDef } from "./document-grid-types";
import { DocumentGridRow } from "./document-grid-row";

export function parseTSV(text: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let insideQuotes = false;

  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i];
    const nextChar = normalized[i + 1];

    if (char === '"') {
      if (insideQuotes && nextChar === '"') {
        currentCell += '"';
        i++; // skip escaped quote
      } else {
        insideQuotes = !insideQuotes;
      }
    } else if (char === "\t" && !insideQuotes) {
      currentRow.push(currentCell.trim());
      currentCell = "";
    } else if (char === "\n" && !insideQuotes) {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = "";
    } else {
      currentCell += char;
    }
  }

  // Push last cell & row
  currentRow.push(currentCell.trim());
  if (currentRow.some((c) => c.length > 0)) {
    rows.push(currentRow);
  }

  return rows;
}

const DEFAULT_COLUMN_WIDTH = 100;
/** Narrowest a column can be dragged to. */
const MIN_DRAG_WIDTH = 48;
const LAYOUT_STORAGE_KEY = "erp.documentGrid.columnLayouts";

type ColumnLayout = Record<string, number>;

/**
 * Dragged layouts, one per set of visible columns (turning a column on or off
 * starts from the defaults again). Each holds every column's share of the width.
 */
function readStoredLayouts(): Record<string, ColumnLayout> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const layouts: Record<string, ColumnLayout> = {};
    for (const [signature, layout] of Object.entries(parsed as Record<string, unknown>)) {
      if (!layout || typeof layout !== "object" || Array.isArray(layout)) continue;
      const entries = Object.entries(layout as Record<string, unknown>).filter(
        (entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0
      );
      if (entries.length > 0) layouts[signature] = Object.fromEntries(entries);
    }
    return layouts;
  } catch {
    return {};
  }
}

function storeLayout(signature: string, layout: ColumnLayout) {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ ...readStoredLayouts(), [signature]: layout }));
  } catch {
    // Storage blocked (private window): the layout just isn't remembered.
  }
}

/** The thin line on a header's right edge. Dragging it moves width between this column and the next. */
function ColumnResizeHandle({ label, onPointerDown }: { label: string; onPointerDown: (event: React.PointerEvent<HTMLSpanElement>) => void }) {
  return (
    <span
      // A mouse affordance only: hidden from assistive tech so the header keeps its plain name.
      aria-hidden="true"
      data-resize-handle={label}
      onPointerDown={onPointerDown}
      className="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize touch-none after:absolute after:inset-y-1.5 after:left-1/2 after:w-px after:bg-border hover:after:w-0.5 hover:after:bg-primary"
    />
  );
}

export interface DocumentGridProps<TLine = any> {
  columns: DocumentGridColumnDef<TLine>[];
  fields: { id: string }[];
  lines?: TLine[];
  previews?: DocumentLinePreview[];
  register: UseFormRegister<any>;
  control?: any;
  errors?: any;
  taxCodes?: DocumentLineTaxOption[];
  minorUnit: number;
  currencyCode: string;
  amountsIncludeTax?: boolean;
  onAppend: () => void;
  onRemove: (index: number) => void;
  onDuplicate?: (index: number) => void;
  /** Moves a line to another place: from the row menu, or by dragging its number. */
  onMove?: (from: number, to: number) => void;
  onPasteTSV?: (tsvRows: string[][], startRow: number, startColId: string) => void;
  className?: string;
  emptyState?: React.ReactNode;
}

export function DocumentGrid<TLine = any>({
  columns,
  fields,
  lines,
  previews,
  register,
  control,
  errors,
  taxCodes = [],
  minorUnit,
  currencyCode,
  amountsIncludeTax = false,
  onAppend,
  onRemove,
  onDuplicate,
  onMove,
  onPasteTSV,
  className,
  emptyState,
}: DocumentGridProps<TLine>) {
  "use no memo";
  const containerRef = useRef<HTMLDivElement>(null);
  const VIRTUALIZATION_THRESHOLD = 25;
  const shouldVirtualize = fields.length > VIRTUALIZATION_THRESHOLD;
  // A long document draws only the lines on screen, so there a line moves from its menu.
  const rowsRef = useRef<HTMLTableSectionElement>(null);
  const { gripProps } = useDragReorder({
    container: rowsRef,
    disabled: !onMove || shouldVirtualize,
    onReorder: (order, id) => onMove?.(fields.findIndex((field) => field.id === id), order.indexOf(id)),
  });
  const moveUp = onMove && ((index: number) => index > 0 && onMove(index, index - 1));
  const moveDown = onMove && ((index: number) => index < fields.length - 1 && onMove(index, index + 1));

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns imperative layout helpers; component opts out via "use no memo"
  const rowVirtualizer = useVirtualizer({
    count: shouldVirtualize ? fields.length : 0,
    getScrollElement: () => containerRef.current,
    estimateSize: () => 48,
    overscan: 6,
  });

  // Filter visible columns
  const visibleColumns = useMemo(
    () => columns.filter((col) => col.isVisible !== false),
    [columns]
  );

  // Dragged layouts, remembered per browser. Loaded after mount so the server
  // render and the first client render match.
  const signature = visibleColumns.map((col) => col.id).join(",");
  const [layouts, setLayouts] = useState<Record<string, ColumnLayout>>({});
  useEffect(() => {
    const stored = readStoredLayouts();
    if (Object.keys(stored).length > 0) setLayouts(stored);
  }, []);
  const layout = layouts[signature];
  const layoutTotal = layout ? visibleColumns.reduce((sum, col) => sum + (layout[col.id] ?? 0), 0) : 0;
  const hasLayout = Boolean(layout) && visibleColumns.every((col) => (layout?.[col.id] ?? 0) > 0);

  // Default widths are minimums: nothing is squeezed below them, so the grid
  // scrolls sideways when the columns don't fit.
  const tableMinWidth = visibleColumns.reduce((sum, col) => sum + (col.width ?? DEFAULT_COLUMN_WIDTH), 0);
  const columnWidthStyle = (col: DocumentGridColumnDef<TLine>) => {
    // A dragged layout keeps each column's share of the width, like the section tables.
    if (hasLayout) return `${((layout![col.id] / layoutTotal) * 100).toFixed(4)}%`;
    return col.flex ? "auto" : `${col.width ?? DEFAULT_COLUMN_WIDTH}px`;
  };

  // Dragging a column's right edge moves width between it and the next column,
  // so only that edge moves and the table keeps its size.
  const startResize = (index: number, event: React.PointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    const headerCells = visibleColumns.map((col) =>
      containerRef.current?.querySelector<HTMLElement>(`th[data-col-id="${col.id}"]`)
    );
    const startPx = headerCells.map((cell) => cell?.getBoundingClientRect().width ?? 0);
    if (startPx.some((width) => width <= 0) || index + 1 >= startPx.length) return;
    const pair = startPx[index] + startPx[index + 1];
    if (pair < MIN_DRAG_WIDTH * 2) return;
    const handle = event.currentTarget;
    const dir = getComputedStyle(handle).direction === "rtl" ? -1 : 1;
    const startX = event.clientX;
    handle.setPointerCapture(event.pointerId);
    let latest: ColumnLayout | null = null;
    const onMove = (move: PointerEvent) => {
      const left = Math.min(pair - MIN_DRAG_WIDTH, Math.max(MIN_DRAG_WIDTH, startPx[index] + (move.clientX - startX) * dir));
      const widths = [...startPx];
      widths[index] = left;
      widths[index + 1] = pair - left;
      latest = Object.fromEntries(visibleColumns.map((col, i) => [col.id, Math.round(widths[i] * 10) / 10]));
      setLayouts((prev) => ({ ...prev, [signature]: latest! }));
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      if (latest) storeLayout(signature, latest);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };



  // Focus helpers for coordinate-based Excel navigation
  const focusCol = useCallback((row: number, targetColId: string) => {
    if (!containerRef.current) return;
    let elem = containerRef.current.querySelector<HTMLElement>(
      `[data-grid-row="${row}"][data-grid-col-id="${targetColId}"]`
    );
    if (!elem && targetColId === "discountValue") {
      elem = containerRef.current.querySelector<HTMLElement>(
        `[data-grid-row="${row}"][data-grid-col-id="discount"]`
      );
    }
    if (!elem) {
      elem = containerRef.current.querySelector<HTMLElement>(`[data-grid-row="${row}"]`);
    }
    if (elem) {
      elem.focus();
      if (elem instanceof HTMLInputElement) elem.select();
    }
  }, []);

  const focusColWithRetry = useCallback((row: number, targetColId: string) => {
    let attempts = 0;
    const tryFocus = () => {
      attempts++;
      let elem = containerRef.current?.querySelector<HTMLElement>(
        `[data-grid-row="${row}"][data-grid-col-id="${targetColId}"]`
      );
      if (!elem && targetColId === "discountValue") {
        elem = containerRef.current?.querySelector<HTMLElement>(
          `[data-grid-row="${row}"][data-grid-col-id="discount"]`
        );
      }
      if (!elem) {
        elem = containerRef.current?.querySelector<HTMLElement>(`[data-grid-row="${row}"]`);
      }
      if (elem) {
        elem.focus();
        if (elem instanceof HTMLInputElement) elem.select();
      } else if (attempts < 8) {
        requestAnimationFrame(tryFocus);
      }
    };
    requestAnimationFrame(tryFocus);
  }, []);

  const focusLastCellOfRow = useCallback((row: number) => {
    const elems = containerRef.current?.querySelectorAll<HTMLElement>(`[data-grid-row="${row}"]`);
    if (elems && elems.length > 0) {
      const target = elems[elems.length - 1];
      target.focus();
      if (target instanceof HTMLInputElement) target.select();
    }
  }, []);

  // Coordinate-based keyboard navigation:
  // - Enter commits and moves DOWN to the same column on the next row (Excel-grade ergonomics)
  // - Shift+Enter moves UP to the same column on the previous row
  // - Tab / Shift-Tab navigates across visible editable inputs within the row and wraps across rows
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent, colId: string) => {
      const target = e.currentTarget as HTMLElement;
      const rowAttr = target.getAttribute("data-grid-row");
      const rowIndex = rowAttr ? parseInt(rowAttr, 10) : -1;
      if (rowIndex < 0) return;

      const totalRows = fields.length;

      // Handle Enter and Shift+Enter
      if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        // Only intercept Enter for INPUT, SELECT, or the item-picker trigger button.
        // Plain action buttons (like Delete or More Actions) must retain native Enter activation!
        const isGridInteractive =
          target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          (target.tagName === "BUTTON" && target.getAttribute("data-grid-col-id") === "item");

        if (isGridInteractive) {
          e.preventDefault();
          const targetColId = target.getAttribute("data-grid-col-id") || colId;

          if (e.shiftKey) {
            // Shift+Enter: Move UP to same column on previous row
            if (rowIndex > 0) {
              focusCol(rowIndex - 1, targetColId);
            }
          } else {
            // Enter: Move DOWN to same column on next row
            if (rowIndex === totalRows - 1) {
              onAppend();
              if (totalRows + 1 > VIRTUALIZATION_THRESHOLD) {
                requestAnimationFrame(() => rowVirtualizer.scrollToIndex(rowIndex + 1));
              }
              focusColWithRetry(rowIndex + 1, targetColId);
            } else {
              if (shouldVirtualize) {
                rowVirtualizer.scrollToIndex(rowIndex + 1);
                focusColWithRetry(rowIndex + 1, targetColId);
              } else {
                focusCol(rowIndex + 1, targetColId);
              }
            }
          }
          return;
        }
      }

      // Handle Tab and Shift+Tab
      if (e.key === "Tab") {
        const rowElements = Array.from(
          containerRef.current?.querySelectorAll<HTMLElement>(`[data-grid-row="${rowIndex}"]`) ?? []
        );
        const currentCellIndex = rowElements.indexOf(target);
        if (currentCellIndex === -1) return;

        if (!e.shiftKey) {
          // Tab forward
          if (currentCellIndex < rowElements.length - 1) {
            // Move to next cell in same row
            e.preventDefault();
            const nextElem = rowElements[currentCellIndex + 1];
            nextElem.focus();
            if (nextElem instanceof HTMLInputElement) nextElem.select();
          } else {
            // Last cell of row -> wrap to first cell of next row; exit naturally on final row
            if (rowIndex === totalRows - 1) {
              return;
            }
            e.preventDefault();
            const nextRowElems = containerRef.current?.querySelectorAll<HTMLElement>(
              `[data-grid-row="${rowIndex + 1}"]`
            );
            const targetCell = nextRowElems?.[0];
            if (targetCell) {
              targetCell.focus();
              if (targetCell instanceof HTMLInputElement) targetCell.select();
            }
          }
        } else {
          // Shift+Tab backward
          if (currentCellIndex > 0) {
            e.preventDefault();
            const prevElem = rowElements[currentCellIndex - 1];
            prevElem.focus();
            if (prevElem instanceof HTMLInputElement) prevElem.select();
          } else if (rowIndex > 0) {
            e.preventDefault();
            focusLastCellOfRow(rowIndex - 1);
          }
        }
      }
    },
    [fields.length, onAppend, focusCol, focusColWithRetry, focusLastCellOfRow, rowVirtualizer, shouldVirtualize]
  );

  // Multi-row TSV clipboard paste handler for Excel / Google Sheets
  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const text = e.clipboardData.getData("text/plain");
      if (!text || (!text.includes("\t") && !text.includes("\n"))) {
        return; // Single value paste, let default input handler proceed
      }
      // Multi-line text without tabs pasted into a description box is just a longer description.
      if (e.target instanceof HTMLTextAreaElement && !text.includes("\t")) return;

      const rows = parseTSV(text);
      if (rows.length === 0) return;

      // Skip header row if copied with table headers
      if (rows.length > 1) {
        const firstCell = rows[0][0]?.toLowerCase() ?? "";
        const secondCell = rows[0][1]?.toLowerCase() ?? "";
        if (
          firstCell === "item" ||
          firstCell === "sku" ||
          firstCell === "description" ||
          firstCell === "product" ||
          firstCell === "name" ||
          secondCell === "qty" ||
          secondCell === "quantity" ||
          secondCell === "description"
        ) {
          rows.shift();
        }
      }

      const activeElement = document.activeElement;
      const startRow = activeElement
        ? parseInt(activeElement.getAttribute("data-grid-row") || "0", 10)
        : 0;
      const startColId =
        activeElement?.getAttribute("data-grid-col-id") ||
        (visibleColumns.find((c) => c.id === "description") ? "description" : "item");

      e.preventDefault();

      if (onPasteTSV) {
        onPasteTSV(rows, startRow, startColId);
      }
    },
    [onPasteTSV, visibleColumns]
  );

  const virtualItems = shouldVirtualize ? rowVirtualizer.getVirtualItems() : [];
  const paddingTop = virtualItems.length > 0 ? virtualItems[0].start : 0;
  const paddingBottom =
    virtualItems.length > 0
      ? rowVirtualizer.getTotalSize() - virtualItems[virtualItems.length - 1].end
      : 0;

  return (
    <div className={cn("w-full min-w-0 space-y-3", className)}>
      <div
        ref={containerRef}
        onPaste={handlePaste}
        className={cn(
          "relative w-full min-w-0 overflow-x-auto rounded-lg border border-border/80 bg-surface shadow-xs",
          shouldVirtualize && "max-h-[540px] overflow-y-auto"
        )}
      >
        {/* Fixed layout with real minimums: columns never shrink below their width,
            the flexible ones share what is left, and when there is not enough room
            the grid scrolls sideways instead of clipping cells. */}
        <table
          className="line-item-table w-full table-fixed border-collapse text-left"
          style={{ minWidth: `${tableMinWidth}px` }}
        >
          <colgroup>
            {visibleColumns.map((col) => (
              <col key={col.id} style={{ width: columnWidthStyle(col) }} />
            ))}
          </colgroup>
          <thead>
            <tr
              className={cn(
                "border-b border-border/80 bg-surface-muted/60 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground select-none",
                shouldVirtualize && "sticky top-0 z-10 bg-surface-muted/95 backdrop-blur-xs"
              )}
            >
              {visibleColumns.map((col, index) => (
                <th
                  key={col.id}
                  data-col-id={col.id}
                  className={cn(
                    "relative py-2 px-2 align-bottom font-semibold leading-tight break-words",
                    col.align === "right" && "text-right",
                    col.align === "center" && "text-center",
                    col.headerClassName
                  )}
                >
                  {typeof col.header === "function" ? col.header() : col.header}
                  {col.resizable && visibleColumns[index + 1]?.resizable && (
                    <ColumnResizeHandle
                      label={typeof col.header === "string" ? col.header : col.id}
                      onPointerDown={(event) => startResize(index, event)}
                    />
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody ref={rowsRef} className="divide-y divide-border/50">
            <SmoothOrder container={rowsRef} order={shouldVirtualize ? "" : fields.map((field) => field.id).join("|")}>
            {fields.length === 0 ? (
              <tr>
                <td
                  colSpan={visibleColumns.length}
                  className="py-8 text-center text-xs text-muted-foreground italic"
                >
                  {emptyState ?? "No lines added yet. Click 'Add line' below to start."}
                </td>
              </tr>
            ) : shouldVirtualize ? (
              <>
                {paddingTop > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={visibleColumns.length} style={{ height: `${paddingTop}px`, padding: 0, border: 0 }} />
                  </tr>
                )}
                {virtualItems.map((virtualRow) => {
                  const index = virtualRow.index;
                  const field = fields[index];
                  if (!field) return null;
                  return (
                    <DocumentGridRow
                      key={field.id}
                      index={index}
                      virtualIndex={virtualRow.index}
                      measureRef={rowVirtualizer.measureElement}
                      fieldId={field.id}
                      isLastRow={index === fields.length - 1}
                      isFirstRow={index === 0}
                      columns={visibleColumns}
                      register={register}
                      control={control}
                      errors={errors}
                      taxCodes={taxCodes}
                      minorUnit={minorUnit}
                      currencyCode={currencyCode}
                      amountsIncludeTax={amountsIncludeTax}
                      fallbackLine={lines?.[index]}
                      fallbackPreview={previews?.[index]}
                      handleKeyDown={handleKeyDown}
                      duplicateLine={onDuplicate}
                      removeLine={onRemove}
                      moveLineUp={moveUp}
                      moveLineDown={moveDown}
                    />
                  );
                })}
                {paddingBottom > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={visibleColumns.length} style={{ height: `${paddingBottom}px`, padding: 0, border: 0 }} />
                  </tr>
                )}
              </>
            ) : (
              fields.map((field, index) => (
                <DocumentGridRow
                  key={field.id}
                  index={index}
                  fieldId={field.id}
                  gripProps={onMove && gripProps}
                  isLastRow={index === fields.length - 1}
                  isFirstRow={index === 0}
                  columns={visibleColumns}
                  register={register}
                  control={control}
                  errors={errors}
                  taxCodes={taxCodes}
                  minorUnit={minorUnit}
                  currencyCode={currencyCode}
                  amountsIncludeTax={amountsIncludeTax}
                  fallbackLine={lines?.[index]}
                  fallbackPreview={previews?.[index]}
                  handleKeyDown={handleKeyDown}
                  duplicateLine={onDuplicate}
                  removeLine={onRemove}
                  moveLineUp={moveUp}
                  moveLineDown={moveDown}
                />
              ))
            )}
            </SmoothOrder>
          </tbody>
        </table>
      </div>

      <button
        type="button"
        className="dashed-add-button"
        onClick={() => {
          const nextIndex = fields.length;
          onAppend();
          if (fields.length + 1 > VIRTUALIZATION_THRESHOLD) {
            requestAnimationFrame(() => rowVirtualizer.scrollToIndex(nextIndex));
          }
        }}
      >
        <Plus className="size-4" /> Add line
      </button>
    </div>
  );
}
