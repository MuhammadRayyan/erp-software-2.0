"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import { textControl } from "./control-styles";

export type AutoGrowTextareaProps = React.ComponentProps<"textarea"> & {
  /**
   * The current value when it can change without typing (an item picked, a paste
   * into the grid, a draft restored). The box re-measures whenever it changes.
   */
  watchValue?: unknown;
};

/**
 * A textarea that grows with its text, so long descriptions are never hidden,
 * and can still be dragged taller. Starts one line high in grids.
 */
export function AutoGrowTextarea({ className, rows = 1, watchValue, ref, onInput, ...props }: AutoGrowTextareaProps) {
  const innerRef = React.useRef<HTMLTextAreaElement | null>(null);

  const fit = React.useCallback(() => {
    const el = innerRef.current;
    if (!el) return;
    // Never shrink below a height the user dragged to.
    const dragged = Number(el.dataset.draggedHeight ?? 0);
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight + (el.offsetHeight - el.clientHeight), dragged)}px`;
  }, []);

  React.useLayoutEffect(() => {
    fit();
  }, [fit, watchValue]);

  // Re-measure when the column gets wider or narrower (window resize, column drag).
  React.useEffect(() => {
    const el = innerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastWidth = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== lastWidth) {
        lastWidth = el.clientWidth;
        fit();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fit]);

  const setRefs = React.useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as React.RefObject<HTMLTextAreaElement | null>).current = node;
    },
    [ref],
  );

  return (
    <textarea
      ref={setRefs}
      rows={rows}
      dir="auto"
      onInput={(event) => {
        fit();
        onInput?.(event);
      }}
      onPointerUp={(event) => {
        // Remember a manual drag on the resize handle so typing doesn't undo it.
        const el = event.currentTarget;
        if (el.style.height && el.offsetHeight > el.scrollHeight + 2) el.dataset.draggedHeight = String(el.offsetHeight);
      }}
      className={cn("block w-full resize-y overflow-hidden leading-snug", textControl, className)}
      {...props}
    />
  );
}
