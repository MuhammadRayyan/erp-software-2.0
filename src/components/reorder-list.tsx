"use client";

import { useEffect, useMemo, useRef, useState, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { DragGrip } from "@/components/drag-grip";
import { moveItem } from "@/components/reorder-list-model";
import { SmoothOrder } from "@/components/smooth-order";
import { useDragReorder } from "@/components/use-drag-reorder";
import { cn } from "@/lib/cn";

export type ReorderListItem = { id: string; label: string };

/**
 * A list the user puts in order: drag a row's grip, use its arrow buttons, or
 * Alt+↑/↓ anywhere in the row. Each move calls `onReorder` with the whole new
 * order; the parent saves it or keeps it until its own Save. Escape during a
 * drag cancels the drag only (not the popover or dialog around the list). How
 * rows lift, make room and settle is shared (useDragReorder, SmoothOrder).
 *
 * `renderItem` draws the row between the grip and the arrows; `renderBelow`
 * adds content under the row that moves with it, such as a nested
 * ReorderList (a nested list handles its own keys, so Alt+arrows move the
 * innermost row). Used by the list "Columns" chooser, the chart of accounts'
 * Arrange dialog and Customize menu.
 */
export function ReorderList<T extends ReorderListItem>({
  items,
  onReorder,
  ariaLabel,
  renderItem,
  renderBelow,
  itemProps,
  className,
  rowClassName,
  ...listProps
}: {
  /** The rows in their current order. */
  items: readonly T[];
  onReorder: (order: string[]) => void;
  ariaLabel: string;
  renderItem: (item: T, index: number) => ReactNode;
  renderBelow?: (item: T) => ReactNode;
  /** Extra attributes for a row's `li` (e.g. `data-column-id`). */
  itemProps?: (item: T) => Record<string, string | undefined>;
  className?: string;
  /** Classes of the row line (grip, content, arrows). */
  rowClassName?: string;
} & Omit<HTMLAttributes<HTMLUListElement>, "children" | "className" | "aria-label">) {
  const list = useRef<HTMLUListElement>(null);
  const [announcement, setAnnouncement] = useState("");
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const focusAfterMove = useRef<{ id: string; direction: "up" | "down" } | null>(null);
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const { gripProps } = useDragReorder({
    container: list,
    onReorder: (order, id) => {
      announceMove(id, order);
      onReorder(order);
    },
  });

  // Keep keyboard focus on the moved row's arrow button after it changes place.
  useEffect(() => {
    const target = focusAfterMove.current;
    if (!target) return;
    focusAfterMove.current = null;
    const row = rowRefs.current.get(target.id);
    const preferred = row?.querySelector<HTMLButtonElement>(`:scope > [data-reorder-row] [data-move="${target.direction}"]:not(:disabled)`);
    (preferred ?? row?.querySelector<HTMLButtonElement>(":scope > [data-reorder-row] [data-move]:not(:disabled)"))?.focus();
  }, [items]);

  const announceMove = (id: string, nextOrder: string[]) => {
    setAnnouncement(`${byId.get(id)?.label ?? id}: position ${nextOrder.indexOf(id) + 1} of ${nextOrder.length}`);
  };

  const moveBy = (id: string, delta: -1 | 1) => {
    const current = items.map((item) => item.id);
    const index = current.indexOf(id);
    const target = index + delta;
    if (index === -1 || target < 0 || target >= current.length) return;
    const next = moveItem(current, id, target);
    focusAfterMove.current = { id, direction: delta < 0 ? "up" : "down" };
    announceMove(id, next);
    onReorder(next);
  };

  const onRowKeyDown = (event: KeyboardEvent<HTMLLIElement>, id: string) => {
    // A nested list already moved its own row.
    if (event.defaultPrevented) return;
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    moveBy(id, event.key === "ArrowUp" ? -1 : 1);
  };

  return (
    <>
      <ul ref={list} aria-label={ariaLabel} className={className} {...listProps}>
        <SmoothOrder container={list} order={items.map((item) => item.id).join("|")}>
        {items.map((item, index) => {
          const { id } = item;
          return (
            <li
              key={id}
              data-reorder-id={id}
              ref={(node) => {
                if (node) rowRefs.current.set(id, node);
                else rowRefs.current.delete(id);
              }}
              {...itemProps?.(item)}
              onKeyDown={(event) => onRowKeyDown(event, id)}
            >
              <div
                data-reorder-row=""
                className={cn(
                  "group flex h-8 items-center gap-1.5 rounded-[5px] pr-1 text-[13px] hover:bg-surface-muted",
                  rowClassName,
                )}
              >
                <DragGrip {...gripProps(id)} className="h-full" />
                {renderItem(item, index)}
                <span className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                  <button
                    type="button"
                    data-move="up"
                    disabled={index === 0}
                    onClick={() => moveBy(id, -1)}
                    aria-label={`Move ${item.label} up`}
                    className="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    data-move="down"
                    disabled={index === items.length - 1}
                    onClick={() => moveBy(id, 1)}
                    aria-label={`Move ${item.label} down`}
                    className="flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"
                  >
                    <ArrowDown className="size-3.5" />
                  </button>
                </span>
              </div>
              {renderBelow?.(item)}
            </li>
          );
        })}
        </SmoothOrder>
      </ul>
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </>
  );
}
