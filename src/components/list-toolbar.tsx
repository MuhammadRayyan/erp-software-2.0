"use client";

import { useState, type ReactNode } from "react";
import { Search, X, Calendar, ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";
import { Input } from "@/components/ui/input";
import { controlFocusVisible, controlSurface } from "@/components/ui/control-styles";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { periodPresets } from "@/lib/period-presets";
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
          isFiltered && "bg-accent font-medium text-accent-foreground",
          className
        )}
      />
    </div>
  );
}

/**
 * Two dates shown open: a compact pill with a calendar icon, "From" and "To"
 * date inputs and a clear button once a date is set. Statements use it
 * (`ListDateFilter`); lists put their dates behind one button (`DateRangeFilter`).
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
  clearAriaLabel = "Clear date range",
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
  clearAriaLabel?: string;
}) {
  const hasValue = Boolean(from || to);
  const inputClass = "w-28 cursor-pointer bg-transparent text-xs text-foreground outline-none [color-scheme:light_dark]";
  return (
    <div
      className={cn(
        "inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-input bg-surface-raised px-2.5 text-xs shadow-[0_1px_1px_rgb(15_23_42/0.03)] transition-colors focus-within:ring-2 focus-within:ring-ring/50",
        hasValue && "bg-primary/5",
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
          aria-label={fromLabel}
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
          aria-label={toLabel}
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

/** A typed date. The first digits of a year are dates too (year 2, 20, 202): those stay in the field, so the list loads once, with the whole year. */
function TypedDate({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel: string }) {
  const [unfinished, setUnfinished] = useState("");
  return (
    <Input
      type="date"
      className="h-8"
      aria-label={ariaLabel}
      value={unfinished || value}
      onChange={(event) => {
        const next = event.target.value;
        const wait = next !== "" && next < "1000";
        setUnfinished(wait ? next : "");
        if (!wait) onChange(next);
      }}
      onBlur={() => setUnfinished("")}
    />
  );
}

/** "3 Dec", "3 Dec 2025": the year only when it is not this one. */
function shortDate(value: string) {
  // Typed into the address: shown as it is.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return formatDate(value, value.slice(0, 4) === getBusinessTodayIso().slice(0, 4) ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/**
 * The dates of a list, on one button: the usual periods are one click away, and
 * any other range is typed underneath. The button says what is chosen.
 */
export function DateRangeFilter({
  fromDate,
  toDate,
  onFromChange,
  onToChange,
  onClear,
  fromAriaLabel = "Date from",
  toAriaLabel = "Date to",
  presets: offerPresets = true,
  className,
}: {
  fromDate: string;
  toDate: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  onClear?: () => void;
  fromAriaLabel?: string;
  toAriaLabel?: string;
  /** `false` where the two dates are not one period (a project's start and target end). */
  presets?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const has = Boolean(fromDate || toDate);
  const presets = offerPresets ? periodPresets(getBusinessTodayIso()) : [];
  const chosen = presets.find((preset) => preset.from === fromDate && preset.to === toDate);
  const text = !has
    ? "Any date"
    : chosen
      ? chosen.label
      : fromDate && toDate
        ? `${shortDate(fromDate)} – ${shortDate(toDate)}`
        : fromDate
          ? `From ${shortDate(fromDate)}`
          : `Until ${shortDate(toDate)}`;
  const choose = (from: string, to: string) => {
    onFromChange(from);
    onToChange(to);
    if (!from && !to) onClear?.();
    setOpen(false);
  };
  const row = (active: boolean) =>
    cn(
      "flex h-8 w-full items-center rounded-[5px] px-2 text-left text-[13px] outline-none hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring",
      active && "bg-accent font-medium text-accent-foreground hover:bg-accent",
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Filter by date: ${text}`}
          className={cn(
            controlSurface,
            controlFocusVisible,
            "inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 px-3 text-xs sm:text-sm",
            has ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground",
            className,
          )}
        >
          {text}
          <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-60 p-1.5" align="start">
        <button type="button" className={row(!has)} onClick={() => choose("", "")}>
          Any date
        </button>
        {presets.map((preset) => (
          <button key={preset.label} type="button" className={row(chosen === preset)} onClick={() => choose(preset.from, preset.to)}>
            {preset.label}
          </button>
        ))}
        <div className="mt-1.5 grid gap-1.5 border-t border-border px-2 pt-2.5 pb-1.5">
          {(
            [
              ["From", fromDate, onFromChange, fromAriaLabel],
              ["To", toDate, onToChange, toAriaLabel],
            ] as const
          ).map(([label, value, onChange, ariaLabel]) => (
            <label key={label} className="grid grid-cols-[2.25rem_1fr] items-center gap-2 text-[13px] text-muted-foreground">
              {label}
              <TypedDate value={value} onChange={onChange} ariaLabel={ariaLabel} />
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** What a list is narrowed to, as chips that a click removes, and "Clear all" at the end. */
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
      {children}
      {onClearAll && (
        <button
          type="button"
          onClick={onClearAll}
          className="ml-1 cursor-pointer rounded px-1.5 py-1 font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          Clear all
        </button>
      )}
    </div>
  );
}
