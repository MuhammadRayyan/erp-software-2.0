"use client";

import { cn } from "@/lib/cn";
import { Select, type SelectOption } from "@/components/ui/select";

/**
 * A status filter option. Use a flat string for a simple list, or an
 * `{ label, options }` group for a headed group (e.g. Document vs Payment).
 */
export type StatusOption =
  | { value: string; label: string }
  | { label: string; options: { value: string; label: string }[] };

function toSelectOptions(options: StatusOption[]): SelectOption[] {
  return options.flatMap((option) =>
    "options" in option
      ? option.options.map((child) => ({ value: child.value, label: child.label, group: option.label }))
      : [{ value: option.value, label: option.label }],
  );
}

/**
 * Shared status filter dropdown for list tables: the app's `Select` with
 * optional headed groups, styled consistently with `ToolbarSelect`.
 * Replaces the 3 inconsistent patterns that existed (ToolbarSelect flat list,
 * DropdownMenu grouped, raw native select grouped).
 */
export function StatusFilterSelect({
  value,
  onChange,
  options,
  ariaLabel = "Filter by status",
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  options: StatusOption[];
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div>
      <Select
        value={value}
        onValueChange={onChange}
        options={toSelectOptions(options)}
        ariaLabel={ariaLabel}
        className={cn("w-auto", className)}
      />
    </div>
  );
}
