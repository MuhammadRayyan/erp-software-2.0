"use client";

import * as React from "react";
import Link from "@/components/ui/link";
import { cn } from "@/lib/cn";

/** Any of these marks the active tab inside a tab bar. */
const ACTIVE_SELECTOR = '[data-state="active"], [aria-current="page"], [aria-selected="true"]';

/**
 * The moving highlight of a tab bar: a pill behind the active tab or a line
 * under it, sliding to the newly active tab. It measures the active child of
 * its parent (which must be `position: relative`), so it works with Radix
 * tabs, link tabs and plain buttons alike. The first placement does not
 * animate, and users who prefer reduced motion get no animation at all.
 *
 * Once placed it sets `data-indicator="ready"` on the parent, so tab styles
 * can drop their own static highlight (shown until then, e.g. before hydration).
 */
export function TabIndicator({ variant, className }: { variant: "pill" | "underline"; className?: string }) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [box, setBox] = React.useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [animate, setAnimate] = React.useState(false);

  React.useLayoutEffect(() => {
    const container = ref.current?.parentElement;
    if (!container) return;
    let frame = 0;
    const measure = () => {
      const active = container.querySelector<HTMLElement>(ACTIVE_SELECTOR);
      // Hidden (display:none) bars measure 0×0: wait until they are shown, then
      // place without animating instead of sliding in from the corner.
      if (!active || active.offsetWidth === 0) {
        delete container.dataset.indicator;
        setAnimate(false);
        setBox(null);
        return;
      }
      container.dataset.indicator = "ready";
      const next = { left: active.offsetLeft, top: active.offsetTop, width: active.offsetWidth, height: active.offsetHeight };
      setBox((prev) => {
        if (prev && prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height) return prev;
        if (!prev) {
          // First placement: turn transitions on only after it is painted.
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => setAnimate(true));
        }
        // The open tab is in view where the bar is wider than its room (a phone).
        const scroller = container.scrollWidth > container.clientWidth + 1 ? container : container.parentElement;
        if (scroller && (next.left < scroller.scrollLeft || next.left + next.width > scroller.scrollLeft + scroller.clientWidth)) scroller.scrollLeft = Math.max(0, next.left - 24);
        return next;
      });
    };
    const resize = new ResizeObserver(measure);
    const observeChildren = () => {
      resize.disconnect();
      resize.observe(container);
      for (const child of Array.from(container.children)) resize.observe(child);
    };
    observeChildren();
    measure();
    const mutations = new MutationObserver((records) => {
      // Tabs added or removed later are watched too.
      if (records.some((record) => record.type === "childList")) observeChildren();
      measure();
    });
    mutations.observe(container, { subtree: true, attributes: true, attributeFilter: ["data-state", "aria-current", "aria-selected"], childList: true, characterData: true });
    return () => {
      cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      delete container.dataset.indicator;
    };
  }, []);

  return (
    <span
      ref={ref}
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute z-0",
        variant === "pill" ? "rounded-[6px] bg-surface-raised shadow-xs" : "h-0.5 rounded-full bg-primary",
        animate && "transition-[transform,width,height] duration-200 ease-out motion-reduce:transition-none",
        !box && "opacity-0",
        className,
      )}
      style={
        box
          ? variant === "pill"
            ? { left: 0, top: 0, width: box.width, height: box.height, transform: `translate(${box.left}px, ${box.top}px)` }
            : { left: 0, top: box.top + box.height - 2, width: box.width, transform: `translateX(${box.left}px)` }
          : undefined
      }
    />
  );
}

export interface TabNavItem {
  key: string;
  label: React.ReactNode;
  /** A link tab; otherwise `onSelect` makes it a button. */
  href?: string;
}

/**
 * An underline tab bar (sections of a record page). Link tabs move the line at
 * once on click, before the next page arrives, so the switch feels immediate.
 */
export function TabNav({
  items,
  active,
  onSelect,
  ariaLabel,
  className,
  itemClassName,
  innerClassName,
}: {
  items: TabNavItem[];
  active: string;
  onSelect?: (key: string) => void;
  ariaLabel: string;
  className?: string;
  itemClassName?: string;
  innerClassName?: string;
}) {
  const [pending, setPending] = React.useState<string | null>(null);
  const [lastActive, setLastActive] = React.useState(active);
  if (active !== lastActive) {
    setLastActive(active);
    setPending(null);
  }
  const current = pending ?? active;

  return (
    <nav aria-label={ariaLabel} className={cn("tab-scroll no-scrollbar overflow-x-auto border-b border-border", className)}>
      <div role={items.some((item) => item.href) ? undefined : "tablist"} className={cn("group/tabnav relative flex min-w-max gap-6", innerClassName)}>
        {items.map((item) => {
          const isActive = item.key === current;
          const classes = cn(
            "relative z-10 flex items-center gap-1.5 px-0.5 py-2.5 text-[13px] font-medium whitespace-nowrap transition-colors",
            isActive
              ? "text-foreground shadow-[inset_0_-2px_0_var(--primary)] group-data-[indicator=ready]/tabnav:shadow-none"
              : "text-muted-foreground hover:text-foreground",
            itemClassName,
          );
          if (item.href) {
            return (
              <Link
                key={item.key}
                href={item.href}
                className={classes}
                aria-current={isActive ? "page" : undefined}
                onClick={(event) => {
                  // A new-tab/window click leaves this page as it is.
                  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  setPending(item.key);
                }}
              >
                {item.label}
              </Link>
            );
          }
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={classes}
              onClick={() => {
                setPending(item.key);
                onSelect?.(item.key);
              }}
            >
              {item.label}
            </button>
          );
        })}
        <TabIndicator variant="underline" />
      </div>
    </nav>
  );
}
