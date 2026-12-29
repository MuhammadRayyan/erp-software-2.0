"use client";

import { ReportDate, ReportFilter, ReportFilterBar } from "@/components/reports/report-filter-bar";
import { useState } from "react";
import { COMPARE_WORDS } from "@/modules/reports/report-periods";
import { Select } from "@/components/ui/select";

const BASIS_OPTIONS = [
  { value: "accrual", label: "Accrual basis" },
  { value: "cash", label: "Cash basis" },
];

const PL_COMPARE_OPTIONS = [
  { value: "none", label: "No comparison" },
  { value: "prior_period", label: COMPARE_WORDS.periodBefore },
  { value: "prior_year", label: "Same period last year" },
  { value: "last_3_months", label: "Last 3 months" },
  { value: "last_4_quarters", label: "Last 4 quarters" },
  { value: "custom", label: "Custom dates" },
];

const BS_COMPARE_OPTIONS = [
  { value: "none", label: "No comparison" },
  { value: "prior_month", label: "Month before" },
  { value: "prior_quarter", label: "Quarter before" },
  { value: "prior_year", label: "Year before" },
  { value: "custom", label: "Custom date" },
];

export function ProfitLossFilterForm({
  dateFrom = "",
  dateTo = "",
  basis,
  compareMode,
  compareDateFrom = "",
  compareDateTo = "",
}: {
  dateFrom?: string;
  dateTo?: string;
  basis: "accrual" | "cash";
  compareMode: string;
  compareDateFrom?: string;
  compareDateTo?: string;
}) {
  const [selectedBasis, setSelectedBasis] = useState<"accrual" | "cash">(basis);
  const [selectedCompareMode, setSelectedCompareMode] = useState(compareMode);

  return (
    <ReportFilterBar>
      <ReportDate label="From" name="dateFrom" value={dateFrom} />
      <ReportDate label="To" name="dateTo" value={dateTo} />
      <ReportFilter label="Basis">
        <div className="mt-1 w-36">
          <Select
            name="basis"
            ariaLabel="Basis"
            value={selectedBasis}
            onValueChange={(next) => setSelectedBasis(next === "cash" ? "cash" : "accrual")}
            options={BASIS_OPTIONS}
            className="text-foreground"
          />
        </div>
      </ReportFilter>
      <ReportFilter label="Compare">
        <div className="mt-1 w-44">
          <Select
            name="compareMode"
            ariaLabel="Compare"
            value={selectedCompareMode}
            onValueChange={setSelectedCompareMode}
            options={PL_COMPARE_OPTIONS}
            className="text-foreground"
          />
        </div>
      </ReportFilter>
      {selectedCompareMode === "custom" && (
        <>
          <ReportDate label="Compare from" name="compareDateFrom" value={compareDateFrom} />
          <ReportDate label="Compare to" name="compareDateTo" value={compareDateTo} />
        </>
      )}
      <span className="order-last ml-auto hidden text-xs text-muted-foreground self-center xl:inline">
        {selectedBasis === "cash"
          ? "Cash basis: counted when paid"
          : "Accrual basis: counted when invoiced"}
      </span>
    </ReportFilterBar>
  );
}

export function BalanceSheetFilterForm({
  throughDate = "",
  compareMode,
  compareThroughDate = "",
}: {
  throughDate?: string;
  compareMode: string;
  compareThroughDate?: string;
}) {
  const [selectedCompareMode, setSelectedCompareMode] = useState(compareMode);

  return (
    <ReportFilterBar>
      <ReportDate label="As of" name="throughDate" value={throughDate} />
      <ReportFilter label="Compare">
        <div className="mt-1 w-44">
          <Select
            name="compareMode"
            ariaLabel="Compare"
            value={selectedCompareMode}
            onValueChange={setSelectedCompareMode}
            options={BS_COMPARE_OPTIONS}
            className="text-foreground"
          />
        </div>
      </ReportFilter>
      {selectedCompareMode === "custom" && (
        <ReportDate label="Compare as of" name="compareThroughDate" value={compareThroughDate} />
      )}
    </ReportFilterBar>
  );
}
