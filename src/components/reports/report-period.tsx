"use client";

import { useRef } from "react";
import { useFinancialYearStartMonth } from "@/components/financial-year-provider";
import { Select } from "@/components/ui/select";
import { getBusinessTodayIso } from "@/core/format";
import { periodPresets } from "@/lib/period-presets";
import { ReportDate, ReportFilter } from "./report-filter-bar";

/** The days of a report: a period with one click, or From and To. */
export function ReportPeriod({ from = "", to = "" }: { from?: string; to?: string }) {
  const dates = useRef<HTMLDivElement>(null);
  const startMonth = useFinancialYearStartMonth();
  const presets = periodPresets(getBusinessTodayIso(), { startMonth });
  const chosen = presets.find((preset) => preset.from === from && preset.to === to)?.label ?? "";
  return (
    <>
      <ReportFilter label="Period" className="no-print">
        <div className="mt-1 w-36">
          <Select
            ariaLabel="Period"
            value={chosen}
            onValueChange={(label) => {
              const preset = presets.find((item) => item.label === label);
              const inputs = dates.current?.querySelectorAll("input");
              if (!preset || !inputs?.length) return;
              inputs[0].value = preset.from;
              inputs[1].value = preset.to;
              inputs[0].form?.requestSubmit();
            }}
            options={[...(chosen ? [] : [{ value: "", label: from || to ? "Custom dates" : "All dates" }]), ...presets.map(({ label }) => ({ value: label, label }))]}
            className="text-foreground"
          />
        </div>
      </ReportFilter>
      <div ref={dates} className="contents">
        <ReportDate label="From" name="dateFrom" value={from} />
        <ReportDate label="To" name="dateTo" value={to} />
      </div>
    </>
  );
}
