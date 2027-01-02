"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useFinancialYearStartMonth } from "@/components/financial-year-provider";
import { DateRangeFilter } from "@/components/list-toolbar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { getBusinessTodayIso } from "@/core/format";
import { ALL_DATES, OVERVIEW_PERIOD_KEY, periodPresets, periodToStore, type ChosenPeriod } from "@/lib/period-presets";
import { rememberPreference } from "@/lib/remember-preference";

/** One click away; the rest, and dates of one's own, are behind the button beside them. */
const QUICK = ["This month", "Last month", "This quarter", "This year"];

/** The period of the Overview's figures, in its address and remembered for the next visit. */
export function OverviewControls({ businessId, from = "", to = "" }: { businessId: string; from?: string; to?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const startMonth = useFinancialYearStartMonth();
  const shown = `${from}|${to}`;
  // The pill moves on the click; the address follows once the server has answered. In January two periods are the same days: the one clicked stays.
  const [clicked, setClicked] = useState<{ label: string; days: string } | null>(null);
  const quick = [
    ...periodPresets(getBusinessTodayIso(), { untilToday: true, startMonth }).filter((period) => QUICK.includes(period.label)),
    { label: ALL_DATES, from: "", to: "" },
  ];
  const daysOf = (period: { from: string; to: string }) => `${period.from}|${period.to}`;
  const [loading, setLoading] = useState("");
  const same = quick.filter((period) => daysOf(period) === shown);
  const active = loading && loading !== shown && clicked ? clicked.label : same.find((period) => period.label === clicked?.label)?.label ?? same.at(-1)?.label ?? null;

  const apply = (period: ChosenPeriod) => {
    setClicked(period.label ? { label: period.label, days: daysOf(period) } : null);
    setLoading(period.label ? daysOf(period) : "");
    rememberPreference(businessId, OVERVIEW_PERIOD_KEY, periodToStore(period));
    router.replace(`${pathname}?${new URLSearchParams({ from: period.from, to: period.to })}`, { scroll: false });
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <SegmentedControl
        ariaLabel="Quick period"
        size="md"
        options={quick.map(({ label }) => ({ value: label, label }))}
        value={active}
        onValueChange={(label) => {
          const period = quick.find((entry) => entry.label === label);
          if (period) apply(period.label === ALL_DATES ? { from: "", to: "" } : period);
        }}
      />
      <DateRangeFilter key={shown} fromDate={from} toDate={to} onChoose={apply} presets="until today" showDays anyText="Choose dates" fromAriaLabel="Period from" toAriaLabel="Period to" />
    </div>
  );
}
