"use client";

import * as React from "react";
import type { Editor } from "@tiptap/react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Columns3,
  Hash,
  MoreHorizontal,
  MoreVertical,
  PanelTop,
  Plus,
  Sigma,
  Table2,
  TableCellsMerge,
  TableCellsSplit,
  Trash2,
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { FILL_COLORS, RICH_TABLE_LIMITS, richTablePrint, type FillColor, type RichTable } from "../rich-text";
import { addColumn, addRow, alignColumns, inTable, insertTable, moveColumn, moveRow, resetColumnWidths, setColumnWidths, tableSelection, toggleTableOption, wholeTable } from "./rich-doc-extensions";
import { ColorChoices, MenuChoice, ToolbarMenu, focusText } from "./rich-doc-menu";

const PICKER = { rows: 6, columns: 8 };

/** Hover (or arrow keys and Enter) over a grid to choose the size of a new table. */
function TableSizePicker({ onPick }: { onPick: (rows: number, columns: number) => void }) {
  const [size, setSize] = React.useState({ rows: 3, columns: 3 });
  const step = (rows: number, columns: number) =>
    setSize((now) => ({ rows: Math.min(PICKER.rows, Math.max(1, now.rows + rows)), columns: Math.min(PICKER.columns, Math.max(1, now.columns + columns)) }));
  return (
    <DropdownMenuItem
      aria-label={`Insert table, ${size.columns} × ${size.rows}`}
      className="h-auto flex-col items-center gap-1.5 p-2 focus:bg-transparent"
      onSelect={() => onPick(size.rows, size.columns)}
      onKeyDown={(event) => {
        const move = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] }[event.key];
        if (!move) return;
        event.preventDefault();
        event.stopPropagation();
        step(move[0], move[1]);
      }}
    >
      <span className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${PICKER.columns}, 1rem)` }} aria-hidden="true">
        {Array.from({ length: PICKER.rows * PICKER.columns }, (_, index) => {
          const row = Math.floor(index / PICKER.columns) + 1;
          const column = (index % PICKER.columns) + 1;
          return (
            <span
              key={index}
              data-size={`${column}x${row}`}
              onPointerEnter={() => setSize({ rows: row, columns: column })}
              className={cn("size-4 rounded-[3px] border", row <= size.rows && column <= size.columns ? "border-primary bg-primary/20" : "border-border bg-surface")}
            />
          );
        })}
      </span>
      <span className="text-xs tabular-nums text-muted-foreground">{size.columns} × {size.rows}</span>
    </DropdownMenuItem>
  );
}

/** The toolbar's table button: the size of a new table, or in a table what applies to all of it and to the selected cells. */
export function TableToolbarMenu({ editor }: { editor: Editor }) {
  const inside = inTable(editor);
  const attrs = editor.getAttributes("table");
  const { map, table, top, bottom, left, right } = inside ? tableSelection(editor) : { map: null, table: null, top: 0, bottom: 1, left: 0, right: 1 };
  const hasHeader = table ? Array.from({ length: map.width }, (_, column) => table.nodeAt(map.map[column])).every((cell) => cell?.type.name === "tableHeader") : false;
  const cell = editor.getAttributes("tableCell").background ?? editor.getAttributes("tableHeader").background ?? null;
  return (
    <ToolbarMenu editor={editor} label="Table" active={inside} trigger={<Table2 className="size-3.5" />} className={inside ? "min-w-52" : "min-w-0"}>
      {inside ? (
        <>
          <MenuChoice checked={hasHeader} onSelect={() => editor.chain().focus().toggleHeaderRow().run()}>
            <PanelTop className="size-4" /> Header row
          </MenuChoice>
          <MenuChoice checked={attrs.numberRows === true} onSelect={() => toggleTableOption(editor, "numberRows")}>
            <Hash className="size-4" /> Number rows
          </MenuChoice>
          <MenuChoice checked={attrs.totalRow === true} onSelect={() => toggleTableOption(editor, "totalRow")}>
            <Sigma className="size-4" /> Total row
          </MenuChoice>
          <DropdownMenuItem onSelect={() => resetColumnWidths(editor)}>
            <Columns3 className="size-4" /> Reset column widths
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={bottom - top < 2 && right - left < 2} onSelect={() => editor.chain().focus().mergeCells().run()}>
            <TableCellsMerge className="size-4" /> Merge cells
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!editor.can().splitCell()} onSelect={() => editor.chain().focus().splitCell().run()}>
            <TableCellsSplit className="size-4" /> Split cell
          </DropdownMenuItem>
          <ColorChoices label="Cell colour" kind="fill" colors={FILL_COLORS} current={cell as FillColor | null} onPick={(color) => editor.chain().focus().setCellAttribute("background", color).run()} />
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => editor.chain().focus().deleteTable().run()} className="text-danger focus:text-danger">
            <Trash2 className="size-4" /> Delete table
          </DropdownMenuItem>
        </>
      ) : (
        <TableSizePicker onPick={(rows, columns) => insertTable(editor, rows, columns)} />
      )}
    </ToolbarMenu>
  );
}

type Box = { left: number; top: number; width: number; height: number };
type Placed = {
  /** The table's own position in the text. */
  pos: number;
  table: Box;
  /** Where each column ends, but the last. */
  borders: { index: number; left: number }[];
  /** The caret's row and column; null when the caret is in another table or in none. */
  row: Box | null;
  column: Box | null;
};

/** Where the table under the pointer, or else the one with the caret, stands in the editor. */
function placeTable(editor: Editor, frame: HTMLElement, hovered: HTMLElement | null): Placed | null {
  const active = inTable(editor) ? tableSelection(editor) : null;
  const activeWrapper = active ? (editor.view.nodeDOM(active.tableStart - 1) as HTMLElement | null) : null;
  const wrapper = hovered && editor.view.dom.contains(hovered) ? hovered : activeWrapper;
  const element = wrapper?.querySelector("table");
  if (!wrapper || !element) return null;
  const origin = frame.getBoundingClientRect();
  const boxOf = (rect: DOMRect): Box => ({ left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height });
  const visible = boxOf(wrapper.getBoundingClientRect());
  const inner = boxOf(element.getBoundingClientRect());
  const table = { ...inner, left: Math.max(inner.left, visible.left), width: Math.min(inner.width, visible.width) };
  const end = table.left + table.width;
  const pos = editor.view.posAtDOM(element.tBodies[0], 0) - 1;
  // Column borders come from the column widths, which merged cells do not change.
  const numbered = element.hasAttribute("data-numbered") ? 1 : 0;
  const shares = Array.from(element.querySelectorAll("col")).map((column) => Number.parseFloat(column.style.width) || 0);
  const sum = shares.reduce((total, share) => total + share, 0) || 1;
  let at = inner.left;
  const edges = shares.map((share) => (at += (share / sum) * inner.width));
  const borders = edges.slice(numbered, -1).map((left, index) => ({ index, left })).filter(({ left }) => left > table.left && left < end);
  if (!active || wrapper !== activeWrapper) return { pos, table, borders, row: null, column: null };
  const rows = element.tBodies[0].rows;
  const first = rows[active.top]?.getBoundingClientRect();
  const last = rows[active.bottom - 1]?.getBoundingClientRect();
  const columnLeft = active.left + numbered ? edges[active.left + numbered - 1] : inner.left;
  const columnRight = edges[active.right + numbered - 1];
  const columnMiddle = (columnLeft + columnRight) / 2;
  return {
    pos,
    table,
    borders,
    row: first && last ? { ...boxOf(first), height: last.bottom - first.top } : null,
    column: columnMiddle > table.left && columnMiddle < end ? { left: columnLeft, width: columnRight - columnLeft, top: table.top, height: 0 } : null,
  };
}

const HANDLE = "absolute z-10 inline-flex items-center justify-center rounded-[5px] border border-border-strong bg-surface-raised text-muted-foreground shadow-xs transition-colors hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:border-primary data-[state=open]:text-primary";
const EDGE = "absolute z-10 inline-flex items-center justify-center rounded-[4px] bg-surface-muted text-muted-foreground transition-colors hover:bg-primary/15 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const keepSelection = (event: React.MouseEvent) => event.preventDefault();

function TableHandle({ editor, label, className, style, icon, children }: { editor: Editor; label: string; className?: string; style: React.CSSProperties; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={label} title={label} onMouseDown={keepSelection} className={cn(HANDLE, className)} style={style}>
          {icon}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48" onCloseAutoFocus={focusText(editor)}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The handles on a table: a menu on the caret's row and column, "+" along the
 * right and bottom edges, and column borders to drag. They stand over the
 * text, so nothing moves when they come and go.
 */
export function TableHandles({ editor, frame }: { editor: Editor; frame: React.RefObject<HTMLDivElement | null> }) {
  const [placed, setPlaced] = React.useState<Placed | null>(null);
  const [focused, setFocused] = React.useState(editor.isFocused);
  const hovered = React.useRef<HTMLElement | null>(null);

  React.useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let queued = 0;
    const place = () => {
      cancelAnimationFrame(queued);
      queued = requestAnimationFrame(() => {
        if (editor.isDestroyed || !frame.current) return;
        // An open menu takes the focus out of the text; its handle stays.
        const inUse = editor.isFocused || Boolean(frame.current.querySelector("[data-table-handles] [data-state=open]"));
        const next = inUse || hovered.current ? placeTable(editor, frame.current, hovered.current) : null;
        setPlaced((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
        setFocused(inUse);
      });
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (event.type === "pointerleave") hovered.current = null;
      else if (editor.view.dom.contains(target)) hovered.current = target.closest<HTMLElement>(".tableWrapper");
      place();
    };
    const observer = new ResizeObserver(place);
    observer.observe(editor.view.dom);
    editor.on("transaction", place).on("focus", place).on("blur", place);
    element.addEventListener("pointerover", onPointer);
    element.addEventListener("pointerleave", onPointer);
    // A wide table scrolls sideways in its own box.
    element.addEventListener("scroll", place, true);
    place();
    return () => {
      cancelAnimationFrame(queued);
      observer.disconnect();
      editor.off("transaction", place).off("focus", place).off("blur", place);
      element.removeEventListener("pointerover", onPointer);
      element.removeEventListener("pointerleave", onPointer);
      element.removeEventListener("scroll", place, true);
    };
  }, [editor, frame]);

  if (!placed) return null;
  const { table, row, column, borders, pos } = placed;

  const size = () => {
    const node = editor.state.doc.nodeAt(pos);
    return node ? richTablePrint(node.toJSON() as RichTable) : null;
  };
  const growRow = (add: () => void) => {
    const now = size();
    if (now && now.rows.length >= RICH_TABLE_LIMITS.rows) toast.error(`A table can have up to ${RICH_TABLE_LIMITS.rows} rows.`);
    else add();
  };
  const growColumn = (add: () => void) => {
    const now = size();
    if (now && now.columns.length >= RICH_TABLE_LIMITS.columns) toast.error(`A table can have up to ${RICH_TABLE_LIMITS.columns} columns.`);
    else add();
  };

  // Dragging a border moves width between the two columns beside it; the text changes once, when let go.
  function startResize(index: number, event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const print = size();
    const wrapper = editor.view.nodeDOM(pos) as HTMLElement | null;
    const element = wrapper?.querySelector("table");
    if (!print || !element) return;
    const columns = Array.from(element.querySelectorAll("col")).slice(print.numberRows ? 1 : 0);
    const start = print.widths.columns;
    const pair = start[index] + start[index + 1];
    const minimum = Math.max(3, Math.min(6, pair / 2));
    if (pair < minimum * 2) return;
    const width = element.getBoundingClientRect().width;
    const startX = event.clientX;
    const handle = event.currentTarget;
    const startLeft = handle.style.left;
    let left = start[index];
    handle.setPointerCapture(event.pointerId);
    const onMove = (move: PointerEvent) => {
      left = Math.min(pair - minimum, Math.max(minimum, start[index] + ((move.clientX - startX) / width) * 100));
      columns[index].style.width = `${left}%`;
      columns[index + 1].style.width = `${pair - left}%`;
      handle.style.left = `calc(${startLeft} + ${((left - start[index]) / 100) * width}px)`;
    };
    const onUp = (up: PointerEvent) => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      if (up.type === "pointerup" && left !== start[index]) setColumnWidths(editor, pos, { [index]: Math.round(left * 10), [index + 1]: Math.round((pair - left) * 10) });
      else {
        columns[index].style.width = `${start[index]}%`;
        columns[index + 1].style.width = `${start[index + 1]}%`;
      }
      handle.style.left = startLeft;
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  }

  const selection = inTable(editor) ? tableSelection(editor) : null;
  return (
    <div contentEditable={false} data-table-handles>
      {borders.map((border) => (
        <div
          key={border.index}
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize column ${border.index + 1}`}
          onPointerDown={(event) => startResize(border.index, event)}
          className="absolute z-[5] -ml-1 w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-primary after:opacity-0 hover:after:opacity-100 active:after:opacity-100"
          style={{ left: border.left, top: table.top, height: table.height }}
        />
      ))}
      <button type="button" aria-label="Add column at the end" title="Add column" onMouseDown={keepSelection} onClick={() => growColumn(() => { const all = wholeTable(editor, pos); if (all) addColumn(editor, 1, all); })} className={cn(EDGE, "w-3.5")} style={{ left: table.left + table.width + 3, top: table.top, height: table.height }}>
        <Plus className="size-3" />
      </button>
      <button type="button" aria-label="Add row at the end" title="Add row" onMouseDown={keepSelection} onClick={() => growRow(() => { const all = wholeTable(editor, pos); if (all) addRow(editor, 1, 0, all); })} className={cn(EDGE, "h-3.5")} style={{ left: table.left, top: table.top + table.height + 3, width: table.width }}>
        <Plus className="size-3" />
      </button>
      {focused && selection && column ? (
        <TableHandle editor={editor} label="Column options" className="h-4 w-7 -translate-x-1/2 -translate-y-1/2" style={{ left: column.left + column.width / 2, top: column.top }} icon={<MoreHorizontal className="size-3.5" />}>
          <div className="flex items-center gap-1 px-1 py-1" role="group" aria-label="Column alignment">
            {(["left", "center", "right"] as const).map((align) => {
              const Icon = align === "left" ? AlignLeft : align === "center" ? AlignCenter : AlignRight;
              return (
                <DropdownMenuItem key={align} aria-label={`Align column ${align}`} onSelect={() => alignColumns(editor, align)} className="h-7 flex-1 justify-center px-0">
                  <Icon className="size-4" />
                </DropdownMenuItem>
              );
            })}
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => growColumn(() => addColumn(editor, -1))}><Plus className="size-4" /> Insert column left</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => growColumn(() => addColumn(editor, 1))}><Plus className="size-4" /> Insert column right</DropdownMenuItem>
          <DropdownMenuItem disabled={selection.left === 0} onSelect={() => moveColumn(editor, -1)}><ArrowLeft className="size-4" /> Move left</DropdownMenuItem>
          <DropdownMenuItem disabled={selection.right >= selection.map.width} onSelect={() => moveColumn(editor, 1)}><ArrowRight className="size-4" /> Move right</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={selection.right - selection.left >= selection.map.width} onSelect={() => editor.chain().focus().deleteColumn().run()} className="text-danger focus:text-danger">
            <Trash2 className="size-4" /> {selection.right - selection.left > 1 ? "Delete columns" : "Delete column"}
          </DropdownMenuItem>
        </TableHandle>
      ) : null}
      {focused && selection && row ? (
        <TableHandle editor={editor} label="Row options" className="h-7 w-4 -translate-x-1/2 -translate-y-1/2" style={{ left: table.left, top: row.top + row.height / 2 }} icon={<MoreVertical className="size-3.5" />}>
          <DropdownMenuItem onSelect={() => growRow(() => addRow(editor, -1))}><Plus className="size-4" /> Insert row above</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => growRow(() => addRow(editor, 1))}><Plus className="size-4" /> Insert row below</DropdownMenuItem>
          <DropdownMenuItem disabled={selection.top === 0} onSelect={() => moveRow(editor, -1)}><ArrowUp className="size-4" /> Move up</DropdownMenuItem>
          <DropdownMenuItem disabled={selection.bottom >= selection.map.height} onSelect={() => moveRow(editor, 1)}><ArrowDown className="size-4" /> Move down</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={selection.bottom - selection.top >= selection.map.height} onSelect={() => editor.chain().focus().deleteRow().run()} className="text-danger focus:text-danger">
            <Trash2 className="size-4" /> {selection.bottom - selection.top > 1 ? "Delete rows" : "Delete row"}
          </DropdownMenuItem>
        </TableHandle>
      ) : null}
    </div>
  );
}
