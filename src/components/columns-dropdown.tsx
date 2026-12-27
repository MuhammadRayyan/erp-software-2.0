"use client";

import { useCallback, useId, useMemo, type ReactNode } from "react";
import { Columns3, RotateCcw, Rows3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ReorderList } from "@/components/reorder-list";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useTableDensity } from "@/components/use-table-density";
import { ROW_HEIGHT_OPTIONS } from "@/modules/appearance/appearance-options";
import { useSavedColumnChoices, type ColumnVisibility } from "@/components/use-column-visibility";
import {
  COLUMN_ORDER_KEY,
  chooserLayoutFor,
  columnIdOf,
  isDefaultColumnLayout,
  mergeSavedOrder,
  resolveColumnOrder,
  resolveColumnVisibility,
  savedOrderOf,
  type ChooserColumnDef,
  type ColumnChooserEntry,
  type ColumnChooserMeta,
} from "@/components/column-chooser-model";
import { cn } from "@/lib/cn";

export type { ColumnChooserMeta } from "@/components/column-chooser-model";

/** A column of a plain (non-TanStack) list table, for `useColumns` and its `shownColumns`. */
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

function RowHeight({ className }: { className?: string }) {
  const { density, setDensity } = useTableDensity();
  return (
    <div className={className}>
      <p className="pb-1.5 text-xs text-muted-foreground">Row height</p>
      <SegmentedControl ariaLabel="Row height" className="w-full" itemClassName="flex-1" value={density} onValueChange={setDensity} options={ROW_HEIGHT_OPTIONS} />
    </div>
  );
}

/** The same icon for a list whose columns are fixed (the chart of accounts): row height only. */
export function RowHeightButton() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="icon" aria-label="Row height" title="Row height">
          <Rows3 className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3"><RowHeight /></PopoverContent>
    </Popover>
  );
}

type ColumnChooserProps = {
  /** Listed columns in display order. */
  entries: ColumnChooserEntry[];
  visibility: Record<string, boolean>;
  isDefault: boolean;
  onToggle: (id: string) => void;
  onReorder: (order: string[]) => void;
  onReset: () => void;
};

/**
 * How a list is shown, behind one icon: tick a column to show it, drag the grip
 * (or use the arrow buttons / Alt+↑↓) to reorder, Reset for the default columns,
 * and the height of the rows (the same setting as Settings → Appearance).
 * Changes apply at once, like the rest of the list toolbar.
 */
function ColumnChooser({ entries, visibility, isDefault, onToggle, onReorder, onReset }: ColumnChooserProps) {
  const idPrefix = useId();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="icon" className="size-8" aria-label="Columns" title="Columns and row height">
          <Columns3 className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1">
        <ReorderList
          items={entries}
          onReorder={onReorder}
          ariaLabel="Columns"
          className="max-h-[min(60vh,26rem)] overflow-y-auto"
          data-column-chooser=""
          itemProps={(entry) => ({ "data-column-id": entry.id })}
          renderItem={(entry, index) => {
            const checkboxId = `${idPrefix}-${index}`;
            return (
              <>
                <Checkbox
                  id={checkboxId}
                  checked={visibility[entry.id] !== false}
                  disabled={entry.locked}
                  onCheckedChange={() => onToggle(entry.id)}
                  className="disabled:opacity-60"
                />
                <label htmlFor={checkboxId} className={cn("min-w-0 flex-1 truncate select-none", entry.locked ? "cursor-default" : "cursor-pointer")}>
                  {entry.label}
                </label>
              </>
            );
          }}
        />
        <div className="mt-1 border-t border-border pt-1">
          <Button type="button" variant="ghost" size="sm" press={false} className="w-full justify-start gap-2 px-2 font-normal" disabled={isDefault} onClick={onReset}>
            <RotateCcw className="size-3.5 text-muted-foreground" /> Reset columns
          </Button>
        </div>
        <RowHeight className="mt-1 border-t border-border px-2 pt-2 pb-1.5" />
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
 * `shownColumns`: their visible column definitions, in order.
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

  /** For plain tables: the visible column definitions, in the chosen order. */
  const shownColumns = useMemo(() => {
    const position = new Map(columnOrder.map((id, index) => [id, index]));
    return columns
      .filter((def) => columnVisibility[columnIdOf(def) ?? ""] !== false)
      .map((def, index) => ({ def, index, at: position.get(columnIdOf(def) ?? "") ?? index }))
      .sort((a, b) => a.at - b.at || a.index - b.index)
      .map(({ def }) => def);
  }, [columns, columnOrder, columnVisibility]);

  const dropdown =
    orderedEntries.length > 1 ? (
      <ColumnChooser entries={orderedEntries} visibility={columnVisibility} isDefault={isDefault} onToggle={toggle} onReorder={reorder} onReset={reset} />
    ) : null;

  return { columnVisibility, columnOrder, dropdown, shownColumns };
}
