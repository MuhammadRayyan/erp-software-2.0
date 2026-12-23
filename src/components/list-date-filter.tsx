"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/cn";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { DateRangeFields } from "@/components/list-toolbar";

/**
 * Preset date range. The `from`/`to` values are ISO date strings
 * (`YYYY-MM-DD`) computed at click time, so the preset stays correct
 * even if the user opens the page on a different day.
 */
export type DatePreset = {
  /** Stable key for React list rendering. */
  id: string;
  /** Visible label rendered in the toolbar. */
  label: string;
  /** Returns the inclusive `from`/`to` ISO date strings for "now". */
  range: () => { from?: string; to?: string };
};

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function startOfYear(date: Date): Date {
  return new Date(date.getFullYear(), 0, 1);
}

function daysAgo(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() - days);
  return result;
}

function toIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function startOfLastMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() - 1, 1);
}

function endOfLastMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 0);
}

function startOfQuarter(date: Date): Date {
  const currentQuarter = Math.floor(date.getMonth() / 3);
  return new Date(date.getFullYear(), currentQuarter * 3, 1);
}

/** Default preset list — applied across all paginated lists that use the filter. */
const DEFAULT_DATE_PRESETS: DatePreset[] = [
  {
    id: "this-month",
    label: "This month",
    range: () => {
      const now = new Date();
      return { from: toIsoDate(startOfMonth(now)), to: toIsoDate(now) };
    },
  },
  {
    id: "last-30",
    label: "Last 30 days",
    range: () => {
      const now = new Date();
      return { from: toIsoDate(daysAgo(now, 30)), to: toIsoDate(now) };
    },
  },
  {
    id: "last-90",
    label: "Last 90 days",
    range: () => {
      const now = new Date();
      return { from: toIsoDate(daysAgo(now, 90)), to: toIsoDate(now) };
    },
  },
  {
    id: "this-year",
    label: "This year",
    range: () => {
      const now = new Date();
      return { from: toIsoDate(startOfYear(now)), to: toIsoDate(now) };
    },
  },
];

/** Statement date presets — designed for statements of account and aging reports. */
export const STATEMENT_DATE_PRESETS: DatePreset[] = [
  {
    id: "this-month",
    label: "This month",
    range: () => {
      const now = new Date();
      return { from: toIsoDate(startOfMonth(now)), to: toIsoDate(now) };
    },
  },
  {
    id: "last-month",
    label: "Last month",
    range: () => {
      const now = new Date();
      return { from: toIsoDate(startOfLastMonth(now)), to: toIsoDate(endOfLastMonth(now)) };
    },
  },
  {
    id: "this-quarter",
    label: "This quarter",
    range: () => {
      const now = new Date();
      return { from: toIsoDate(startOfQuarter(now)), to: toIsoDate(now) };
    },
  },
  {
    id: "this-year",
    label: "This year",
    range: () => {
      const now = new Date();
      return { from: toIsoDate(startOfYear(now)), to: toIsoDate(now) };
    },
  },
];

const DEBOUNCE_MS = 400;

function buildDateHref(
  pathname: string,
  searchParams: URLSearchParams,
  fromName: string,
  toName: string,
  from: string,
  to: string,
  keepParam?: string,
): string {
  const next = new URLSearchParams(searchParams);
  const kept = keepParam ? new URLSearchParams(window.location.search).get(keepParam) : null;
  if (keepParam && kept) next.set(keepParam, kept);
  // Setting a date filter resets the page to 1 — otherwise we might land on
  // a page that's now empty because the new date range excludes its rows.
  next.delete("page");
  if (from) next.set(fromName, from);
  else next.delete(fromName);
  if (to) next.set(toName, to);
  else next.delete(toName);
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * Server-side date filter for list pages. Renders the shared
 * `DateRangeFields` pill (same look as `DateRangeFilter`) + optional
 * preset shortcuts. The URL is the source of truth — `router.replace()` navigates
 * instead of pushing client state, so the filter is shareable, refresh-
 * safe, and survives a back-button press.
 *
 * Inputs are debounced (400 ms) so manual typing doesn't spam
 * navigations; blur commits immediately. Presets + Clear commit
 * synchronously. The `searchParams` prop (server-rendered URLSearchParams
 * with `pageSize`/etc.) is preserved across commits so other filter
 * state doesn't get clobbered.
 *
 * @param pathname       Current list pathname (e.g. `/b/.../sales/invoices`).
 * @param searchParams   Server-rendered URLSearchParams (so `pageSize`
 *                       survives a date change).
 * @param initialFrom    ISO date string for `from` from the URL (or "").
 * @param initialTo      ISO date string for `to` from the URL (or "").
 * @param fromName       URL param name for the lower bound. Defaults to "from".
 * @param toName         URL param name for the upper bound. Defaults to "to".
 * @param fromLabel      Visible label for the lower-bound input.
 * @param toLabel        Visible label for the upper-bound input.
 * @param presets        Preset date-range shortcuts. Pass `[]` to disable.
 * @param keepParam      A parameter set in the browser that a date change keeps.
 * @param className      Extra classes for the wrapper.
 */
export function ListDateFilter({
  pathname,
  searchParams,
  initialFrom = "",
  initialTo = "",
  fromName = "from",
  toName = "to",
  fromLabel = "From",
  toLabel = "To",
  presets = DEFAULT_DATE_PRESETS,
  keepParam,
  className,
}: {
  pathname: string;
  searchParams: URLSearchParams;
  initialFrom?: string;
  initialTo?: string;
  fromName?: string;
  toName?: string;
  fromLabel?: string;
  toLabel?: string;
  presets?: readonly DatePreset[];
  /** A parameter the browser may have set since the page was drawn (an open tab), kept when the dates change. */
  keepParam?: string;
  className?: string;
}) {
  const router = useRouter();
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Re-sync local state when the URL `from`/`to` change (back-button, a
  // preset link, or a programmatic navigation). The React-recommended
  // pattern (https://react.dev/reference/react/useState#storing-information-from-previous-renders)
  // is to compare the prop with its previous render value and adjust
  // during render — this avoids the cascading-render effect lint rule
  // and the extra render that an effect-with-setState introduces.
  const [prevFrom, setPrevFrom] = useState(initialFrom);
  const [prevTo, setPrevTo] = useState(initialTo);
  if (initialFrom !== prevFrom) {
    setPrevFrom(initialFrom);
    setFrom(initialFrom);
  }
  if (initialTo !== prevTo) {
    setPrevTo(initialTo);
    setTo(initialTo);
  }

  // Cancel any pending debounce on unmount so we don't navigate after
  // the component is gone (e.g. user navigated away mid-type).
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const commit = useCallback(
    (nextFrom: string, nextTo: string) => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      const href = buildDateHref(pathname, searchParams, fromName, toName, nextFrom, nextTo, keepParam);
      router.replace(href);
    },
    [pathname, searchParams, fromName, toName, keepParam, router],
  );

  const debouncedCommit = useCallback(
    (nextFrom: string, nextTo: string) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        const href = buildDateHref(pathname, searchParams, fromName, toName, nextFrom, nextTo, keepParam);
        router.replace(href);
      }, DEBOUNCE_MS);
    },
    [pathname, searchParams, fromName, toName, keepParam, router],
  );

  const onFromChange = (value: string) => {
    setFrom(value);
    debouncedCommit(value, to);
  };

  const onToChange = (value: string) => {
    setTo(value);
    debouncedCommit(from, value);
  };

  // Enter commits immediately — saves the user from waiting the 400 ms
  // debounce when they've finished typing and pressed Enter. The
  // debounce still covers calendar-picker drag (which fires onChange
  // once per pick but the user might pick `from` then `to` quickly).
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit(from, to);
    }
  };

  // The preset whose range matches the fields, if any, shows as chosen.
  const activePresetId =
    presets.find((preset) => {
      const range = preset.range();
      return (range.from ?? "") === from && (range.to ?? "") === to;
    })?.id ?? null;

  const applyPreset = (preset: DatePreset) => {
    const { from: pFrom = "", to: pTo = "" } = preset.range();
    setFrom(pFrom);
    setTo(pTo);
    commit(pFrom, pTo);
  };

  const onClear = () => {
    setFrom("");
    setTo("");
    commit("", "");
  };

  const hasFilter = Boolean(from || to);

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 border-b border-border bg-surface px-4 py-2.5 text-xs text-muted-foreground",
        hasFilter && "bg-surface-muted/40",
        className,
      )}
    >
      <DateRangeFields
        from={from}
        to={to}
        onFromChange={onFromChange}
        onToChange={onToChange}
        onClear={onClear}
        onBlur={() => commit(from, to)}
        onKeyDown={onKeyDown}
        fromLabel={fromLabel}
        toLabel={toLabel}
        clearAriaLabel="Clear date filter"
      />
      {presets.length > 0 && (
        <SegmentedControl
          ariaLabel="Quick range"
          className="ml-1"
          itemClassName="py-0.5"
          value={activePresetId}
          onValueChange={(id) => {
            const preset = presets.find((item) => item.id === id);
            if (preset) applyPreset(preset);
          }}
          options={presets.map((preset) => ({ value: preset.id, label: preset.label }))}
        />
      )}
    </div>
  );
}
