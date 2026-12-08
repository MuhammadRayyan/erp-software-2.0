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
  disabled,
  className,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  disabled?: boolean;
  className?: string;
  /** Extra content under the description (a preview swatch, a badge…). */
  children?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      data-state={selected ? "checked" : "unchecked"}
      className={cn(
        "flex w-full cursor-pointer flex-col items-start gap-1.5 rounded-lg border bg-surface p-4 text-left transition-[background-color,box-shadow] outline-none",
        "hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring/60",
        "data-[state=checked]:bg-primary/5 data-[state=checked]:shadow-[inset_0_0_0_1.5px_var(--primary)] data-[state=checked]:hover:bg-primary/[0.07]",
        "disabled:cursor-not-allowed disabled:opacity-60",
        className,
      )}
    >
      <span className="flex items-center gap-2">
        {icon ? <span className="text-primary [&_svg]:size-4" aria-hidden="true">{icon}</span> : null}
        <span className="text-sm font-semibold text-foreground">{title}</span>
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
