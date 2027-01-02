"use client";

import { useRef } from "react";
import { usePathname } from "next/navigation";
import { DateRangeFilter } from "@/components/list-toolbar";
import { rememberPreference } from "@/lib/remember-preference";
import { ALL_DATES, periodToStore, REPORT_PERIOD_KEY, type ChosenPeriod } from "@/lib/period-presets";
import { businessOfPath } from "@/lib/way-back";
import { periodText } from "@/modules/reports/report-periods";
import { ReportFilter } from "./report-filter-bar";

/** The days of a report, on one button. What is chosen applies at once and is what the next report opens on. */
export function ReportPeriod({ from = "", to = "" }: { from?: string; to?: string }) {
  const businessId = businessOfPath(usePathname());
  const fromInput = useRef<HTMLInputElement>(null);
  const toInput = useRef<HTMLInputElement>(null);
  const apply = (period: ChosenPeriod) => {
    if (!fromInput.current || !toInput.current) return;
    rememberPreference(businessId, REPORT_PERIOD_KEY, periodToStore(period));
    fromInput.current.value = period.from;
    toInput.current.value = period.to;
    fromInput.current.form?.requestSubmit();
  };
  return (
    <ReportFilter label="Period">
      <div className="mt-1">
        <span className="hidden text-foreground print:inline">{periodText(from, to)}</span>
        <DateRangeFilter key={`${from}|${to}`} fromDate={from} toDate={to} onChoose={apply} presets="until today" anyText={ALL_DATES} fromAriaLabel="Period from" toAriaLabel="Period to" className="print:hidden" />
        <input ref={fromInput} type="hidden" name="dateFrom" defaultValue={from} />
        <input ref={toInput} type="hidden" name="dateTo" defaultValue={to} />
      </div>
    </ReportFilter>
  );
}
