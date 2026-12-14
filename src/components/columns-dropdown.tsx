"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Columns3, GripVertical, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSavedColumnChoices, type ColumnVisibility } from "@/components/use-column-visibility";
import {
  COLUMN_ORDER_KEY,
  chooserLayoutFor,
  columnIdOf,
  isDefaultColumnLayout,
  mergeSavedOrder,
  moveColumn,
  resolveColumnOrder,
  resolveColumnVisibility,
  savedOrderOf,
  type ChooserColumnDef,
  type ColumnChooserEntry,
  type ColumnChooserMeta,
} from "@/components/column-chooser-model";
import { cn } from "@/lib/cn";

export type { ColumnChooserMeta } from "@/components/column-chooser-model";

/** A column of a plain (non-TanStack) list table, for `useColumns` + `orderColumns`. */
export type PlainColumn<T> = {
  id: string;
  header: string;
  /** `false`: always shown (the column naming the record). */
  enableHiding?: boolean;
  headerClassName?: string;
  className?: string;
  meta?: ColumnChooserMeta;
  cell: (row: T) => ReactNode;
};

type ColumnChooserProps = {
  /** Listed columns in display order. */
  entries: ColumnChooserEntry[];
  visibility: Record<string, boolean>;
  isDefault: boolean;
  onToggle: (id: string) => void;
  onReorder: (order: string[]) => void;
  onReset: () => void;
};

type DragState = { id: string; order: string[]; pointerId: number };

/**
 * The "Columns" button of a list: tick a column to show it, drag the grip (or
 * use the arrow buttons / Alt+↑↓) to reorder, Reset for the defaults.
 * Changes apply at once, like the rest of the list toolbar.
 */
function ColumnChooser({ entries, visibility, isDefault, onToggle, onReorder, onReset }: ColumnChooserProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const idPrefix = useId();
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const focusAfterMove = useRef<{ id: string; direction: "up" | "down" } | null>(null);
  const byId = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);
  const order = drag?.order ?? entries.map((entry) => entry.id);

  // Keep keyboard focus on the moved row's arrow button after it changes place.
  useEffect(() => {
    const target = focusAfterMove.current;
    if (!target) return;
    focusAfterMove.current = null;
    const row = rowRefs.current.get(target.id);
    const preferred = row?.querySelector<HTMLButtonElement>(`[data-move="${target.direction}"]:not(:disabled)`);
    (preferred ?? row?.querySelector<HTMLButtonElement>("[data-move]:not(:disabled)"))?.focus();
  }, [entries]);

  const announceMove = (id: string, nextOrder: string[]) => {
    setAnnouncement(`${byId.get(id)?.label ?? id}: position ${nextOrder.indexOf(id) + 1} of ${nextOrder.length}`);
  };

  const moveBy = (id: string, delta: -1 | 1) => {
    const current = entries.map((entry) => entry.id);
    const index = current.indexOf(id);
    const target = index + delta;
    if (index === -1 || target < 0 || target >= current.length) return;
    const next = moveColumn(current, id, target);
    focusAfterMove.current = { id, direction: delta < 0 ? "up" : "down" };
    announceMove(id, next);
    onReorder(next);
  };

  const onHandlePointerDown = (event: PointerEvent<HTMLSpanElement>, id: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ id, order: entries.map((entry) => entry.id), pointerId: event.pointerId });
  };

  const onHandlePointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    // The dragged row goes before the first other row whose middle is below the pointer.
    let target = 0;
    for (const id of drag.order) {
      if (id === drag.id) continue;
      const rect = rowRefs.current.get(id)?.getBoundingClientRect();
      if (rect && event.clientY > rect.top + rect.height / 2) target += 1;
    }
    if (drag.order.indexOf(drag.id) !== target) setDrag({ ...drag, order: moveColumn(drag.order, drag.id, target) });
  };

  const endDrag = (event: PointerEvent<HTMLSpanElement>, commit: boolean) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const original = entries.map((entry) => entry.id);
    if (commit && drag.order.some((id, index) => id !== original[index])) {
      announceMove(drag.id, drag.order);
      onReorder(drag.order);
    }
    setDrag(null);
  };

  const onRowKeyDown = (event: KeyboardEvent<HTMLLIElement>, id: string) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    moveBy(id, event.key === "ArrowUp" ? -1 : 1);
  };

  return (
    <Popover onOpenChange={(open) => !open && setDrag(null)}>
      <PopoverTrigger asChild>
        <Button variant="secondary" className="gap-2">
          <Columns3 className="size-4" /> Columns
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1" onEscapeKeyDown={(event) => {
          // Escape while dragging only cancels the drag.
          if (!drag) return;
          event.preventDefault();
          setDrag(null);
        }}>
        <ul aria-label="Columns" className="max-h-[min(60vh,26rem)] overflow-y-auto" data-column-chooser="">
          {order.map((id, index) => {
            const entry = byId.get(id);
            if (!entry) return null;
            const checkboxId = `${idPrefix}-${index}`;
            return (
              <li
                key={id}
                ref={(node) => {
                  if (node) rowRefs.current.set(id, node);
                  else rowRefs.current.delete(id);
                }}
                data-column-id={id}
                onKeyDown={(event) => onRowKeyDown(event, id)}
                className={cn(
                  "group flex h-8 items-center gap-1.5 rounded-[5px] pr-1 text-[13px] hover:bg-surface-muted",
                  drag?.id === id && "bg-surface-muted shadow-[0_2px_8px_rgb(15_23_42/0.12)]",
                )}
              >
                <span
                  aria-hidden="true"
                  data-drag-handle=""
                  onPointerDown={(event) => onHandlePointerDown(event, id)}
                  onPointerMove={onHandlePointerMove}
                  onPointerUp={(event) => endDrag(event, true)}
                  onPointerCancel={(event) => endDrag(event, false)}
                  className={cn("flex h-full w-5 shrink-0 touch-none items-center justify-center text-muted-foreground/60 hover:text-muted-foreground", drag ? "cursor-grabbing" : "cursor-grab")}
                >
                  <GripVertical className="size-3.5" />
                </span>
                <Checkbox
                  id={checkboxId}
                  checked={visibility[id] !== false}
                  disabled={entry.locked}
                  onCheckedChange={() => onToggle(id)}
                  className="disabled:opacity-60"
                />
                <label htmlFor={checkboxId} className={cn("min-w-0 flex-1 truncate select-none", entry.locked ? "cursor-default" : "cursor-pointer")}>
                  {entry.label}
                </label>
                <span className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                  <button
                    type="button"
                    data-move="up"
                    disabled={index === 0}
                    onClick={() => moveBy(id, -1)}
                    aria-label={`Move ${entry.label} up`}
                    className="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    data-move="down"
                    disabled={index === order.length - 1}
                    onClick={() => moveBy(id, 1)}
                    aria-label={`Move ${entry.label} down`}
                    className="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"
                  >
                    <ArrowDown className="size-3.5" />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
        <div className="mt-1 border-t border-border pt-1">
          <Button type="button" variant="ghost" size="sm" press={false} className="w-full justify-start gap-2 px-2 font-normal" disabled={isDefault} onClick={onReset}>
            <RotateCcw className="size-3.5 text-muted-foreground" /> Reset
          </Button>
        </div>
        <span aria-live="polite" className="sr-only">
          {announcement}
        </span>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Column choices for one list: which columns show and in what order, saved
 * per user and business (browser copy plus the preferences API under
 * `cols.<storageKey>`).
 *
 * The chooser's entries come from the table's own column definitions (see
 * `chooserLayoutFor`), so every column a list renders — custom fields
 * included — can be shown, hidden and moved without a separate list to keep
 * in step. `enableHiding: false` columns (the number or name that opens the
 * record) stay shown; `select` and `actions` stay at the edges and are not listed.
 * Set `meta.label` when a header is not plain text and `meta.defaultHidden`
 * for columns that start hidden.
 *
 * Pass `columnVisibility` and `columnOrder` into the TanStack table state and
 * render `dropdown` in the toolbar. Plain (non-TanStack) tables can use
 * `orderColumns` to get their visible column definitions in order.
 */
export function useColumns<TColumn extends ChooserColumnDef>({
  storageKey,
  businessId,
  serverSnapshot,
  columns,
}: {
  storageKey: string;
  businessId: string;
  serverSnapshot?: ColumnVisibility;
  columns: readonly TColumn[];
}) {
  const layout = useMemo(() => chooserLayoutFor(columns), [columns]);
  const { saved, save } = useSavedColumnChoices(storageKey, businessId ? { businessId, serverSnapshot } : undefined);
  const defaultOrder = useMemo(() => layout.entries.map((entry) => entry.id), [layout]);

  const columnVisibility = useMemo(() => resolveColumnVisibility(layout.entries, saved), [layout, saved]);
  const listedOrder = useMemo(() => resolveColumnOrder(defaultOrder, savedOrderOf(saved)), [defaultOrder, saved]);
  const columnOrder = useMemo(() => [...layout.leading, ...listedOrder, ...layout.trailing], [layout, listedOrder]);
  const orderedEntries = useMemo(() => {
    const byId = new Map(layout.entries.map((entry) => [entry.id, entry]));
    return listedOrder.map((id) => byId.get(id)).filter((entry): entry is ColumnChooserEntry => Boolean(entry));
  }, [layout, listedOrder]);
  const isDefault = isDefaultColumnLayout(layout.entries, columnVisibility, listedOrder);

  const toggle = useCallback(
    (id: string) => {
      const entry = layout.entries.find((candidate) => candidate.id === id);
      if (!entry || entry.locked) return;
      save((current) => {
        const next = { ...current };
        const shown = !resolveColumnVisibility([entry], current)[id];
        if (shown === entry.defaultVisible) delete next[id];
        else next[id] = shown;
        return next;
      });
    },
    [layout, save],
  );

  const reorder = useCallback(
    (order: string[]) => {
      save((current) => {
        const next = { ...current };
        const merged = mergeSavedOrder(savedOrderOf(current), order);
        const isDefaultOrder = merged.length === defaultOrder.length && merged.every((id, index) => id === defaultOrder[index]);
        if (isDefaultOrder) delete next[COLUMN_ORDER_KEY];
        else next[COLUMN_ORDER_KEY] = merged;
        return next;
      });
    },
    [defaultOrder, save],
  );

  const reset = useCallback(() => save({}), [save]);

  /** For plain tables: the given column definitions, visible ones only, in the chosen order. */
  const orderColumns = useCallback(
    <T extends ChooserColumnDef>(defs: readonly T[]) => {
      const position = new Map(columnOrder.map((id, index) => [id, index]));
      return defs
        .filter((def) => columnVisibility[columnIdOf(def) ?? ""] !== false)
        .map((def, index) => ({ def, index, at: position.get(columnIdOf(def) ?? "") ?? index }))
        .sort((a, b) => a.at - b.at || a.index - b.index)
        .map(({ def }) => def);
    },
    [columnOrder, columnVisibility],
  );

  const dropdown =
    orderedEntries.length > 1 ? (
      <ColumnChooser entries={orderedEntries} visibility={columnVisibility} isDefault={isDefault} onToggle={toggle} onReorder={reorder} onReset={reset} />
    ) : null;

  return { columnVisibility, columnOrder, dropdown, orderColumns, toggle, reorder, reset };
}
