"use client";

import { useState, type ReactNode } from "react";
import { Search, X, ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { controlFocusVisible, controlSurface } from "@/components/ui/control-styles";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { useFinancialYearStartMonth } from "@/components/financial-year-provider";
import { periodPresets, type ChosenPeriod } from "@/lib/period-presets";
export { FilterChip } from "@/components/ui/filter-chip";
export { StatusFilterSelect } from "@/components/status-filter-select";

/** Primary container for list table filters: search, selects, date range, actions. */
export function ListToolbar({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn("list-toolbar mb-3 flex flex-wrap items-center gap-2", className)}>{children}</div>;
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
  fromDate: givenFrom,
  toDate: givenTo,
  onFromChange,
  onToChange,
  onChoose,
  onClear,
  anyText = "Any date",
  fromAriaLabel = "Date from",
  toAriaLabel = "Date to",
  presets: offerPresets = true,
  showDays = false,
  className,
}: {
  fromDate: string;
  toDate: string;
  onFromChange?: (value: string) => void;
  onToChange?: (value: string) => void;
  /** Instead of the two above, where a change loads a report: told once, with a click on a period or on Apply under the typed dates. */
  onChoose?: (period: ChosenPeriod) => void;
  onClear?: () => void;
  anyText?: string;
  fromAriaLabel?: string;
  toAriaLabel?: string;
  /**
   * `false` where the two dates are not one period (a project's start and target end);
   * "until today" where the end is a date that prints (a statement): this month, quarter and year then end today.
   */
  presets?: boolean | "until today";
  /** The button says the days, not the period's name: that stands beside it. */
  showDays?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [clicked, setClicked] = useState("");
  const [typed, setTyped] = useState({ from: givenFrom, to: givenTo });
  const { from: fromDate, to: toDate } = onChoose && open ? typed : { from: givenFrom, to: givenTo };
  const has = Boolean(fromDate || toDate);
  const today = getBusinessTodayIso();
  const startMonth = useFinancialYearStartMonth();
  const presets = offerPresets ? periodPresets(today, { untilToday: offerPresets === "until today", startMonth }) : [];
  // In January "this month" and "this year" can be the same days: the one that was clicked is the one shown.
  const matching = presets.filter((preset) => preset.from === fromDate && preset.to === toDate);
  const chosen = matching.find((preset) => preset.label === clicked) ?? matching.at(onChoose ? -1 : 0);
  const text = !has
    ? anyText
    : chosen && !showDays
      ? chosen.label
      : fromDate && toDate
        ? `${shortDate(fromDate)} – ${shortDate(toDate)}`
        : fromDate
          ? `From ${shortDate(fromDate)}`
          : `Until ${shortDate(toDate)}`;
  const choose = (from: string, to: string, label?: string) => {
    setTyped({ from, to });
    onChoose?.({ from, to, label });
    onFromChange?.(from);
    onToChange?.(to);
    if (!from && !to) onClear?.();
    setOpen(false);
  };
  const row = (active: boolean) =>
    cn(
      "flex h-8 w-full items-center rounded-[5px] px-2 text-left text-[13px] outline-none hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring",
      active && "bg-accent font-medium text-accent-foreground hover:bg-accent",
    );
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) setTyped({ from: givenFrom, to: givenTo }); }}>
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
          {anyText}
        </button>
        {presets.map((preset) => (
          <button key={preset.label} type="button" className={row(chosen === preset)} onClick={() => { setClicked(preset.label); choose(preset.from, preset.to, preset.label); }}>
            {preset.label}
          </button>
        ))}
        <div className="mt-1.5 grid gap-1.5 border-t border-border px-2 pt-2.5 pb-1.5">
          {(
            [
              ["From", fromDate, onChoose ? (from: string) => setTyped((now) => ({ ...now, from })) : onFromChange, fromAriaLabel],
              ["To", toDate, onChoose ? (to: string) => setTyped((now) => ({ ...now, to })) : onToChange, toAriaLabel],
            ] as const
          ).map(([label, value, onChange, ariaLabel]) => (
            <label key={label} className="grid grid-cols-[2.25rem_1fr] items-center gap-2 text-[13px] text-muted-foreground">
              {label}
              <Input type="date" className="h-8" aria-label={ariaLabel} value={value} onChange={(event) => onChange?.(event.target.value)} />
            </label>
          ))}
          {onChoose && <Button type="button" size="sm" variant="secondary" onClick={() => choose(typed.from, typed.to)}>Apply</Button>}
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
