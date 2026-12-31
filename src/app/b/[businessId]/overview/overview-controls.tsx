"use client";

import { usePathname, useRouter } from "next/navigation";
import { DateRangeFilter } from "@/components/list-toolbar";
import { ALL_DATES, OVERVIEW_PERIOD_KEY, periodToStore, type ChosenPeriod } from "@/lib/period-presets";
import { rememberPreference } from "@/lib/remember-preference";

/** The period of the Overview's figures, in its address and remembered for the next visit. */
export function OverviewControls({ businessId, from = "", to = "" }: { businessId: string; from?: string; to?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const apply = (period: ChosenPeriod) => {
    rememberPreference(businessId, OVERVIEW_PERIOD_KEY, periodToStore(period));
    router.replace(`${pathname}?${new URLSearchParams({ from: period.from, to: period.to })}`, { scroll: false });
  };
  return <DateRangeFilter key={`${from}|${to}`} fromDate={from} toDate={to} onChoose={apply} presets="until today" anyText={ALL_DATES} fromAriaLabel="Period from" toAriaLabel="Period to" />;
}
