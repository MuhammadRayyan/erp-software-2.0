"use client";

import * as React from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { isPeriod, monthName, periodLabel } from "@/modules/payroll/payroll-periods";
import { controlDisabled, controlFocusVisible, controlInvalidVisible, controlSurface } from "./control-styles";

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);

/**
 * Picks a month ("2026-12"), shown as "December 2026". The browser's own month
 * field is only a text box in Firefox and Safari, so this one is ours: a year
 * with arrows and twelve months.
 */
export function MonthInput({
  id,
  value,
  onValueChange,
  disabled,
  ariaLabel,
  ariaInvalid,
  ariaDescribedBy,
  allLabel,
  className,
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
  /** "All months": offered below the months, and shown while the value is empty (a filter). */
  allLabel?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const calendarId = React.useId();
  const chosen = isPeriod(value) ? { year: Number(value.slice(0, 4)), month: Number(value.slice(5)) } : null;
  const [year, setYear] = React.useState(chosen?.year ?? new Date().getFullYear());

  return (
    <Popover open={open} onOpenChange={(next) => { if (next && chosen) setYear(chosen.year); setOpen(next); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={calendarId}
          id={id}
          disabled={disabled}
          aria-label={ariaLabel ? `${ariaLabel}: ${chosen ? periodLabel(value) : allLabel ?? "none"}` : undefined}
          aria-invalid={ariaInvalid || undefined}
          aria-describedby={ariaDescribedBy}
          className={cn("flex h-9 w-full items-center justify-between gap-2 rounded-md px-3 text-left text-sm", controlSurface, controlFocusVisible, controlDisabled, controlInvalidVisible, className)}
        >
          <span className={cn("truncate", !chosen && !allLabel && "text-muted-foreground")}>{chosen ? periodLabel(value) : allLabel ?? "Choose a month"}</span>
          <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent id={calendarId} align="start" className="w-64 p-3">
        <div className="flex items-center justify-between">
          <button type="button" aria-label="Year before" className="rounded-md p-1.5 text-muted-foreground hover:bg-surface-muted hover:text-foreground" onClick={() => setYear((current) => current - 1)}>
            <ChevronLeft className="size-4" />
          </button>
          <span className="tabular text-sm font-semibold">{year}</span>
          <button type="button" aria-label="Year after" className="rounded-md p-1.5 text-muted-foreground hover:bg-surface-muted hover:text-foreground" onClick={() => setYear((current) => current + 1)}>
            <ChevronRight className="size-4" />
          </button>
        </div>
        <div className="mt-2 grid grid-cols-3 gap-1">
          {MONTHS.map((month) => {
            const period = `${year}-${String(month).padStart(2, "0")}`;
            const active = period === value;
            return (
              <button
                key={month}
                type="button"
                aria-pressed={active}
                aria-label={periodLabel(period)}
                className={cn("rounded-md px-2 py-1.5 text-sm transition-colors", active ? "bg-primary font-medium text-primary-foreground" : "hover:bg-surface-muted")}
                onClick={() => { onValueChange(period); setOpen(false); }}
              >
                {monthName(month).slice(0, 3)}
              </button>
            );
          })}
        </div>
        {allLabel && (
          <button type="button" aria-pressed={!chosen} className="mt-2 w-full rounded-md border-t border-border px-2 py-1.5 text-sm hover:bg-surface-muted" onClick={() => { onValueChange(""); setOpen(false); }}>{allLabel}</button>
        )}
      </PopoverContent>
    </Popover>
  );
}
