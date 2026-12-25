"use client";

import type { ReactNode } from "react";
import { Search, X, Calendar, RotateCcw } from "lucide-react";
import { cn } from "@/lib/cn";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
export { FilterChip } from "@/components/ui/filter-chip";
export { StatusFilterSelect } from "@/components/status-filter-select";

/** Primary container for list table filters: search, selects, date range, actions. */
export function ListToolbar({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn("mb-3 flex flex-wrap items-center gap-2", className)}>{children}</div>;
}

/** Standard search bar with instant clear button. It takes the room its toolbar has left and gives way first, so the buttons stay on the same line. */
export function SearchInput({
  value,
  onChange,
  placeholder = "Search…",
  ariaLabel,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div className={cn("relative min-w-40 max-w-72 grow basis-44", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input
        className="pl-9 pr-8"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear search"
          className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-surface-muted hover:text-foreground transition-colors"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** Standard select filter dropdown with subtle active state highlighting. */
export function ToolbarSelect({
  value,
  onChange,
  options,
  ariaLabel,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  ariaLabel: string;
  className?: string;
}) {
  const isFiltered = Boolean(value);

  return (
    <div>
      <Select
        value={value}
        onValueChange={onChange}
        options={options}
        ariaLabel={ariaLabel}
        className={cn(
          "w-auto text-xs sm:text-sm transition-all",
          isFiltered && "border-primary/50 bg-primary/5 font-medium text-primary",
          className
        )}
      />
    </div>
  );
}

/**
 * The date-range fields every list date filter shows: a compact pill with a
 * calendar icon, "From" and "To" date inputs and a clear button once a date is
 * set. `DateRangeFilter` (client-state lists) and `ListDateFilter` (URL-driven
 * lists) both render it, so the two look the same.
 */
export function DateRangeFields({
  from,
  to,
  onFromChange,
  onToChange,
  onClear,
  onBlur,
  onKeyDown,
  fromLabel = "From",
  toLabel = "To",
  fromAriaLabel,
  toAriaLabel,
  clearAriaLabel = "Clear date range",
  className,
}: {
  from: string;
  to: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  onClear: () => void;
  onBlur?: () => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  fromLabel?: string;
  toLabel?: string;
  fromAriaLabel?: string;
  toAriaLabel?: string;
  clearAriaLabel?: string;
  className?: string;
}) {
  const hasValue = Boolean(from || to);
  const inputClass = "w-28 cursor-pointer bg-transparent text-xs text-foreground outline-none [color-scheme:light_dark]";
  return (
    <div
      className={cn(
        "inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-input bg-surface-raised px-2.5 text-xs shadow-[0_1px_1px_rgb(15_23_42/0.03)] transition-colors focus-within:ring-2 focus-within:ring-ring/50",
        hasValue && "bg-primary/5",
        className,
      )}
    >
      <Calendar className={cn("size-3.5 shrink-0", hasValue ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
      <label className="inline-flex items-center gap-1.5">
        <span className="font-medium text-muted-foreground select-none">{fromLabel}</span>
        <input
          type="date"
          value={from}
          onChange={(event) => onFromChange(event.target.value)}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          aria-label={fromAriaLabel ?? fromLabel}
          className={inputClass}
        />
      </label>
      <span className="text-muted-foreground/60 select-none" aria-hidden="true">–</span>
      <label className="inline-flex items-center gap-1.5">
        <span className="font-medium text-muted-foreground select-none">{toLabel}</span>
        <input
          type="date"
          value={to}
          onChange={(event) => onToChange(event.target.value)}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          aria-label={toAriaLabel ?? toLabel}
          className={inputClass}
        />
      </label>
      {hasValue && (
        <button
          type="button"
          onClick={onClear}
          aria-label={clearAriaLabel}
          className="ml-0.5 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors outline-none hover:bg-surface-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/** Standard unified date range filter pill: replaces awkward raw separate date inputs. */
export function DateRangeFilter({
  fromDate,
  toDate,
  onFromChange,
  onToChange,
  onClear,
  fromAriaLabel = "Date from",
  toAriaLabel = "Date to",
  className,
}: {
  fromDate: string;
  toDate: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  onClear?: () => void;
  fromAriaLabel?: string;
  toAriaLabel?: string;
  className?: string;
}) {
  const handleClear = () => {
    onFromChange("");
    onToChange("");
    onClear?.();
  };

  return (
    <DateRangeFields
      from={fromDate}
      to={toDate}
      onFromChange={onFromChange}
      onToChange={onToChange}
      onClear={handleClear}
      fromAriaLabel={fromAriaLabel}
      toAriaLabel={toAriaLabel}
      className={className}
    />
  );
}

/** Standard row of active filter chips with a cohesive Reset All button. */
export function ActiveFiltersRow({
  children,
  onClearAll,
  className,
}: {
  children?: ReactNode;
  onClearAll?: () => void;
  className?: string;
}) {
  if (!children) return null;

  return (
    <div className={cn("mb-3 flex flex-wrap items-center gap-1.5 text-xs", className)}>
      <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground mr-1">
        Active filters:
      </span>
      {children}
      {onClearAll && (
        <button
          type="button"
          onClick={onClearAll}
          className="ml-1.5 inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-surface-muted hover:text-foreground transition-colors"
        >
          <RotateCcw className="size-3" /> Reset all
        </button>
      )}
    </div>
  );
}
