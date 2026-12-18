"use client";

import { useEffect, useMemo, useRef, useState, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { moveItem, sameOrder } from "@/components/reorder-list-model";
import { cn } from "@/lib/cn";

export type ReorderListItem = { id: string; label: string };

type DragState = { id: string; order: string[]; pointerId: number };

/**
 * A list the user puts in order: drag a row's grip, use its arrow buttons, or
 * Alt+↑/↓ anywhere in the row. Each move calls `onReorder` with the whole new
 * order; the parent saves it or keeps it until its own Save. Escape during a
 * drag cancels the drag only (not the popover or dialog around the list).
 *
 * `renderItem` draws the row between the grip and the arrows; `renderBelow`
 * adds content under the row that moves with it, such as a nested
 * ReorderList (a nested list handles its own keys, so Alt+arrows move the
 * innermost row). Used by the list "Columns" chooser and the chart of
 * accounts' Arrange dialog.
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
  const [drag, setDrag] = useState<DragState | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const focusAfterMove = useRef<{ id: string; direction: "up" | "down" } | null>(null);
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const order = drag?.order ?? items.map((item) => item.id);

  // Keep keyboard focus on the moved row's arrow button after it changes place.
  useEffect(() => {
    const target = focusAfterMove.current;
    if (!target) return;
    focusAfterMove.current = null;
    const row = rowRefs.current.get(target.id);
    const preferred = row?.querySelector<HTMLButtonElement>(`:scope > [data-reorder-row] [data-move="${target.direction}"]:not(:disabled)`);
    (preferred ?? row?.querySelector<HTMLButtonElement>(":scope > [data-reorder-row] [data-move]:not(:disabled)"))?.focus();
  }, [items]);

  // Escape while dragging cancels the drag only. Listening on the window in the
  // capture phase runs before the popover's or dialog's own Escape handling,
  // which then sees the event as handled.
  useEffect(() => {
    if (!drag) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setDrag(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [drag]);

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

  const onHandlePointerDown = (event: PointerEvent<HTMLSpanElement>, id: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ id, order: items.map((item) => item.id), pointerId: event.pointerId });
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
    if (drag.order.indexOf(drag.id) !== target) setDrag({ ...drag, order: moveItem(drag.order, drag.id, target) });
  };

  const endDrag = (event: PointerEvent<HTMLSpanElement>, commit: boolean) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (commit && !sameOrder(drag.order, items.map((item) => item.id))) {
      announceMove(drag.id, drag.order);
      onReorder(drag.order);
    }
    setDrag(null);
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
      <ul aria-label={ariaLabel} className={className} {...listProps}>
        {order.map((id, index) => {
          const item = byId.get(id);
          if (!item) return null;
          return (
            <li
              key={id}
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
                  drag?.id === id && "bg-surface-muted shadow-[0_2px_8px_rgb(15_23_42/0.12)]",
                  rowClassName,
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
                    disabled={index === order.length - 1}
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
      </ul>
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </>
  );
}
