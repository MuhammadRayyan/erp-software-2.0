"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { moveItem, sameOrder } from "@/components/reorder-list-model";
import { measurePlaces, playFrom, settlePlaces } from "@/components/smooth-order";

/** Within this distance of the scrolling area's edge, dragging scrolls it. */
const EDGE_PX = 44;
const SCROLL_PX = 9;

/**
 * Dragging rows into order, the same everywhere: the row lifts and follows the
 * pointer, the others make room, and when it is let go it settles into its
 * place. Escape puts it back.
 *
 * Give each row `data-reorder-id` (direct children of `container`) and spread
 * `gripProps(id)` on its handle. `onReorder` gets the whole new order once, on
 * drop; set it in state right away and the row lands without a jump.
 */
export function useDragReorder({
  container,
  onReorder,
  disabled = false,
}: {
  container: RefObject<HTMLElement | null>;
  onReorder: (order: string[], movedId: string) => void;
  disabled?: boolean;
}) {
  const latest = useRef({ onReorder, disabled });
  useEffect(() => {
    latest.current = { onReorder, disabled };
  });
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  function lift(event: ReactPointerEvent<HTMLElement>, id: string) {
    const root = container.current;
    if (latest.current.disabled || event.button !== 0 || !root || stop.current) return;
    settlePlaces(root);
    const rows = [...root.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.dataset.reorderId !== undefined);
    const from = rows.findIndex((row) => row.dataset.reorderId === id);
    if (from === -1) return;
    event.preventDefault();
    event.stopPropagation();

    const grip = event.currentTarget;
    const { pointerId, clientY: startY } = event;
    grip.setPointerCapture(pointerId);
    const row = rows[from];
    const order = rows.map((entry) => entry.dataset.reorderId!);
    const top0 = root.getBoundingClientRect().top;
    const boxes = rows.map((entry) => entry.getBoundingClientRect());
    // What the others move by to make room: the row and the gap beside it.
    const room = from + 1 < rows.length ? boxes[from + 1].top - boxes[from].top : from > 0 ? boxes[from].bottom - boxes[from - 1].bottom : 0;
    const scroller = scrollParent(root);
    let pointerY = startY;
    let target = from;
    let frame = 0;

    root.setAttribute("data-reordering", "");
    row.setAttribute("data-dragging", "");
    document.documentElement.setAttribute("data-grabbing", "");

    function follow() {
      const moved = pointerY - startY - (root!.getBoundingClientRect().top - top0);
      const y = Math.max(boxes[0].top - boxes[from].top - 8, Math.min(boxes[boxes.length - 1].bottom - boxes[from].bottom + 8, moved));
      row.style.transform = `translateY(${y}px)`;
      const top = boxes[from].top + y;
      const bottom = boxes[from].bottom + y;
      target = from;
      rows.forEach((other, index) => {
        if (index === from) return;
        const middle = boxes[index].top + boxes[index].height / 2;
        const shift = index < from && top < middle ? room : index > from && bottom > middle ? -room : 0;
        if (shift) target += shift > 0 ? -1 : 1;
        other.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    }

    function scrollNearEdge() {
      frame = requestAnimationFrame(scrollNearEdge);
      const box = scroller === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
      const by = pointerY < box.top + EDGE_PX ? -SCROLL_PX : pointerY > box.bottom - EDGE_PX ? SCROLL_PX : 0;
      if (!by) return;
      const was = scroller.scrollTop;
      scroller.scrollTop += by;
      if (scroller.scrollTop !== was) follow();
    }

    function finish(commit: boolean) {
      release();
      const before = measurePlaces(root);
      const next = moveItem(order, id, target);
      // From here the rows are placed by the page again; playFrom shows the way there.
      root!.removeAttribute("data-reordering");
      root!.setAttribute("data-dropping", "");
      for (const entry of rows) entry.style.transform = "";
      if (commit && !sameOrder(order, next)) flushSync(() => latest.current.onReorder(next, id));
      row.removeAttribute("data-dragging");
      playFrom(before, root, row);
      root!.removeAttribute("data-dropping");
    }

    function release() {
      cancelAnimationFrame(frame);
      grip.removeEventListener("pointermove", onMove);
      grip.removeEventListener("pointerup", onUp);
      grip.removeEventListener("pointercancel", onCancel);
      document.removeEventListener("lostpointercapture", onCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      document.documentElement.removeAttribute("data-grabbing");
      stop.current = null;
    }

    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      pointerY = move.clientY;
      follow();
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId === pointerId) finish(true);
    };
    const onCancel = (cancelled: PointerEvent) => {
      if (cancelled.pointerId === pointerId) finish(false);
    };
    // On the window and first in line, so the popover or dialog around the list
    // sees Escape as handled and stays open.
    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      finish(false);
    };

    grip.addEventListener("pointermove", onMove);
    grip.addEventListener("pointerup", onUp);
    grip.addEventListener("pointercancel", onCancel);
    // The row was taken off the page while held (a refresh, a filter): the browser says so on the document.
    document.addEventListener("lostpointercapture", onCancel);
    window.addEventListener("keydown", onKeyDown, true);
    // The page went away mid-drag.
    stop.current = release;
    frame = requestAnimationFrame(scrollNearEdge);
  }

  return {
    /** For the row's handle. Pointer only: offer Move up and Move down beside it. */
    gripProps: (id: string) => ({
      "data-drag-handle": "",
      "aria-hidden": true as const,
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => lift(event, id),
      // A click that ends a drag is not a click on the row.
      onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
    }),
  };
}

/**
 * For lists the server orders: the order on screen, which is the one just
 * chosen until the server's answer arrives. `choose(null)` goes back (it failed).
 */
export function useChosenOrder(ids: readonly string[]) {
  const saved = ids.join("|");
  const [chosen, setChosen] = useState<{ over: string; order: string[] } | null>(null);
  return {
    order: chosen?.over === saved ? chosen.order : [...ids],
    choose: (order: string[] | null) => setChosen(order && { over: saved, order }),
  };
}

function scrollParent(element: HTMLElement): Element {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight + 1) return node;
  }
  return document.scrollingElement ?? document.documentElement;
}
