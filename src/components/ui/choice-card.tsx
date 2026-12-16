"use client";

import * as React from "react";
import { cn } from "@/lib/cn";

/**
 * A large single-choice option (theme, font, layout, letterhead, provider…):
 * a card with an optional icon, title and one line of description. Selection
 * shows as a primary ring and tint — borders stay neutral app-wide (see
 * globals.css), so never mark selection with `border-primary`.
 *
 * Render a group of these inside an element with `role="radiogroup"` and an
 * `aria-label`; each card is a `role="radio"` button.
 */
export function ChoiceCard({
  selected,
  onSelect,
  title,
  description,
  icon,
  media,
  size = "default",
  disabled,
  className,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  /** A picture above the title (a page thumbnail, an arrangement sketch). */
  media?: React.ReactNode;
  /** "compact": small padding and title, for many small cards in a side panel. */
  size?: "default" | "compact";
  disabled?: boolean;
  className?: string;
  /** Extra content under the description (a preview swatch, a badge…). */
  children?: React.ReactNode;
}) {
  const compact = size === "compact";
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      data-state={selected ? "checked" : "unchecked"}
      className={cn(
        "flex w-full cursor-pointer flex-col items-start rounded-lg border bg-surface text-left transition-[background-color,box-shadow] outline-none",
        compact ? "gap-1 rounded-md p-1.5" : "gap-1.5 p-4",
        "hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring/60",
        "data-[state=checked]:bg-primary/5 data-[state=checked]:shadow-[inset_0_0_0_1.5px_var(--primary)] data-[state=checked]:hover:bg-primary/[0.07]",
        "disabled:cursor-not-allowed disabled:opacity-60",
        className,
      )}
    >
      {media ? <span className="block w-full">{media}</span> : null}
      <span className="flex w-full min-w-0 items-center gap-2">
        {icon ? <span className="text-primary [&_svg]:size-4" aria-hidden="true">{icon}</span> : null}
        <span className={cn("min-w-0 text-foreground", compact ? "text-xs leading-tight font-medium" : "text-sm font-semibold")}>{title}</span>
      </span>
      {description ? <span className="text-xs text-muted-foreground">{description}</span> : null}
      {children}
    </button>
  );
}

/** Grid wrapper for ChoiceCards with radio-group semantics. */
export function ChoiceCardGroup({
  ariaLabel,
  className,
  children,
}: {
  ariaLabel: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cn("grid gap-3", className)}>
      {children}
    </div>
  );
}
