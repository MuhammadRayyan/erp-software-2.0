"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Input } from "@/components/ui/input";
import { useFinancialYearStartMonth } from "@/components/financial-year-provider";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { getBusinessTodayIso } from "@/core/format";
import { periodPresets } from "@/lib/period-presets";

const RANGE_STORAGE_KEY = "uaemanager.overview.range";
const RANGE_PREFERENCE_KEY = "overview.range";
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

type DateRange = { from: string; to: string };

/** Server-loaded snapshot of the last saved range. Decoded in the server page
 *  component from the per-account preferences store and passed in as a prop so
 *  the very first paint can restore the user's last choice without waiting on
 *  a network round-trip. */
export type ServerDateRange = DateRange;

/** The quick periods of the overview; empty dates mean "no bound". */
const SHOWN = ["This month", "Last month", "This quarter", "This year", "Last year"];

/** The browser copy is per business, like the server preference it mirrors. */
const rangeStorageKey = (businessId: string) => `${RANGE_STORAGE_KEY}.${businessId}`;

function readStoredRange(businessId: string): DateRange | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(rangeStorageKey(businessId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const from = typeof record.from === "string" && (record.from === "" || DATE_PATTERN.test(record.from)) ? record.from : "";
    const to = typeof record.to === "string" && (record.to === "" || DATE_PATTERN.test(record.to)) ? record.to : "";
    if (!from && !to) return null;
    return { from, to };
  } catch {
    return null;
  }
}

function persistRange(businessId: string, range: DateRange) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(rangeStorageKey(businessId), JSON.stringify(range));
  } catch {
    // Best-effort persistence (private mode / quota exceeded).
  }
}

function applyRange(router: ReturnType<typeof useRouter>, pathname: string, range: DateRange) {
  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  if (range.from) params.set("from", range.from);
  else params.delete("from");
  if (range.to) params.set("to", range.to);
  else params.delete("to");
  const query = params.toString();
  router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
}

/**
 * Date-range control for the overview page. The URL (`?from=&to=`) is the
 * source of truth — inputs are controlled by the server-provided range and
 * every change writes search params (server-side filtering of period KPIs).
 *
 * Persistence uses two layers:
 *  - localStorage (`uaemanager.overview.range`) for fast first-paint hydration
 *    on a returning device (no network wait).
 *  - The per-account server preferences store (`overview.range` key) so the
 *    last choice syncs across devices and survives a browser-data clear.
 *
 * On a fresh navigation (no `?from`/`?to` in the URL) the component restores
 * the saved range — preferring the server snapshot (already-correct for the
 * signed-in user on any device) and falling back to the localStorage mirror
 * for offline-first hydration.
 */
export function OverviewControls({
  from,
  to,
  serverRange,
  businessId,
}: {
  from?: string;
  to?: string;
  serverRange?: ServerDateRange;
  businessId: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const restoreAttempted = useRef(false);
  const fromValue = from ?? "";
  const toValue = to ?? "";

  // Restore the persisted range when the URL carries none (fresh navigation).
  // Server snapshot wins because it's already user+business scoped; the
  // localStorage mirror is the fallback for the very first mount on a brand
  // new device where the server snapshot hasn't been written yet.
  useEffect(() => {
    if (restoreAttempted.current || from || to) return;
    restoreAttempted.current = true;
    const stored = serverRange ?? readStoredRange(businessId);
    if (stored) applyRange(router, pathname, stored);
  }, [from, to, pathname, router, serverRange, businessId]);

  // Push the next range to both localStorage (synchronous fast cache) and the
  // server preferences endpoint (debounced, fire-and-forget — the URL update
  // already happened and is the authoritative state).
  const lastServerPushRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pushToServer = (range: DateRange) => {
    if (lastServerPushRef.current) clearTimeout(lastServerPushRef.current);
    lastServerPushRef.current = setTimeout(() => {
      // Best-effort: silent fail. The URL is already authoritative; the
      // server snapshot only matters for the next fresh navigation.
      try {
        void fetch(`/api/businesses/${businessId}/preferences`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ preferences: { [RANGE_PREFERENCE_KEY]: JSON.stringify(range) } }),
        }).catch(() => {
          // Swallow network errors — best-effort sync.
        });
      } catch {
        // Swallow.
      }
    }, 600);
  };

  const apply = (next: DateRange) => {
    persistRange(businessId, next);
    pushToServer(next);
    applyRange(router, pathname, next);
  };

  const handleDateInput = (bound: "from" | "to") => (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    if (value && !DATE_PATTERN.test(value)) return;
    apply(bound === "from" ? { from: value, to: toValue } : { from: fromValue, to: value });
  };

  const startMonth = useFinancialYearStartMonth();
  const presets = [...periodPresets(getBusinessTodayIso(), { startMonth }).filter(({ label }) => SHOWN.includes(label)), { label: "All time", from: "", to: "" }];
  const activePreset = presets.find((preset) => preset.from === fromValue && preset.to === toValue);
  // The pill moves on click; the URL (and so `from`/`to`) follows once the
  // server answers, which then clears the optimistic choice.
  const [pendingPreset, setPendingPreset] = useState<string | null>(null);
  const urlKey = `${fromValue}|${toValue}`;
  const [lastUrlKey, setLastUrlKey] = useState(urlKey);
  if (urlKey !== lastUrlKey) {
    setLastUrlKey(urlKey);
    setPendingPreset(null);
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="text-xs font-medium text-muted-foreground">Period</span>
      <Input type="date" value={fromValue} onChange={handleDateInput("from")} aria-label="Period from" className="w-38" />
      <Input type="date" value={toValue} onChange={handleDateInput("to")} aria-label="Period to" className="w-38" />
      <span aria-hidden="true" className="h-5 w-px bg-border" />
      <SegmentedControl
        ariaLabel="Quick period"
        options={presets.map(({ label }) => ({ value: label, label }))}
        value={pendingPreset ?? activePreset?.label ?? null}
        onValueChange={(label) => {
          const preset = presets.find((item) => item.label === label);
          if (!preset) return;
          setPendingPreset(label);
          apply({ from: preset.from, to: preset.to });
        }}
      />
    </div>
  );
}
