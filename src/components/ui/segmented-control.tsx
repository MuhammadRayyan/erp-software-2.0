"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import { TabIndicator } from "./tab-indicator";

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  /** Tooltip text, e.g. when the label is a short code. */
  title?: string;
  /** Greyed: it can't be chosen. */
  disabled?: boolean;
}

/**
 * A single-choice toggle (filters, presets, view modes) that looks like
 * `TabsList` and slides the same pill to the chosen option. Use `Tabs` when
 * each choice shows its own panel; use this when the choice only filters or
 * changes what one view shows.
 *
 * `value` may match no option (e.g. a custom date range), which leaves every
 * option unselected and hides the pill.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  ariaLabel,
  size = "sm",
  className,
  itemClassName,
}: {
  options: readonly SegmentedOption<T>[];
  value: T | null;
  onValueChange: (value: T) => void;
  ariaLabel: string;
  size?: "sm" | "md";
  className?: string;
  itemClassName?: string;
}) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIndex = options.findIndex((option) => option.value === value);

  // Arrow keys move between options and choose them, like a radio group.
  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    let next = (index + step + options.length) % options.length;
    while (options[next].disabled && next !== index) next = (next + step + options.length) % options.length;
    refs.current[next]?.focus();
    onValueChange(options[next].value);
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        "tab-scroll group/segmented relative inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-[8px] border border-border bg-surface-muted p-1 text-muted-foreground no-scrollbar",
        className,
      )}
    >
      {options.map((option, index) => {
        const selected = index === selectedIndex;
        return (
          <button
            key={option.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={option.disabled}
            title={option.title}
            data-state={selected ? "active" : "inactive"}
            tabIndex={selected || (selectedIndex === -1 && index === options.findIndex((entry) => !entry.disabled)) ? 0 : -1}
            onClick={() => onValueChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              "relative z-10 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[6px] font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-muted-foreground",
              size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-[13px]",
              "data-[state=active]:bg-surface-raised data-[state=active]:font-semibold data-[state=active]:text-foreground data-[state=active]:shadow-xs",
              "group-data-[indicator=ready]/segmented:data-[state=active]:bg-transparent group-data-[indicator=ready]/segmented:data-[state=active]:shadow-none",
              itemClassName,
            )}
          >
            {option.label}
          </button>
        );
      })}
      <TabIndicator variant="pill" />
    </div>
  );
}
