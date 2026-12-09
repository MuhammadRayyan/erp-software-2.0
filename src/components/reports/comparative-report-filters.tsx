"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Label } from "@/components/ui/label";

const BASIS_OPTIONS = [
  { value: "accrual", label: "Accrual basis" },
  { value: "cash", label: "Cash basis" },
];

const PL_COMPARE_OPTIONS = [
  { value: "none", label: "No comparison" },
  { value: "prior_period", label: "Prior period + variance" },
  { value: "prior_year", label: "Prior year + variance" },
  { value: "last_3_months", label: "Last 3 months" },
  { value: "last_4_quarters", label: "Last 4 quarters" },
  { value: "custom", label: "Custom dates" },
];

const BS_COMPARE_OPTIONS = [
  { value: "none", label: "No comparison" },
  { value: "prior_month", label: "Prior month" },
  { value: "prior_quarter", label: "Prior quarter" },
  { value: "prior_year", label: "Prior year" },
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
    <form className="mb-6 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface-raised p-3.5">
      <Label className="space-y-1 text-xs font-normal text-muted-foreground">
        From
        <Input
          name="dateFrom"
          type="date"
          defaultValue={dateFrom}
          className="mt-1 w-38 text-foreground"
        />
      </Label>
      <Label className="space-y-1 text-xs font-normal text-muted-foreground">
        To
        <Input
          name="dateTo"
          type="date"
          defaultValue={dateTo}
          className="mt-1 w-38 text-foreground"
        />
      </Label>
      <Label className="space-y-1 text-xs font-normal text-muted-foreground">
        Basis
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
      </Label>
      <Label className="space-y-1 text-xs font-normal text-muted-foreground">
        Compare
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
      </Label>
      {selectedCompareMode === "custom" && (
        <>
          <Label className="space-y-1 text-xs font-normal text-muted-foreground">
            Compare from
            <Input
              name="compareDateFrom"
              type="date"
              defaultValue={compareDateFrom}
              className="mt-1 w-38 text-foreground"
            />
          </Label>
          <Label className="space-y-1 text-xs font-normal text-muted-foreground">
            Compare to
            <Input
              name="compareDateTo"
              type="date"
              defaultValue={compareDateTo}
              className="mt-1 w-38 text-foreground"
            />
          </Label>
        </>
      )}
      <Button type="submit" variant="secondary">Update</Button>
      <span className="ml-auto hidden text-xs text-muted-foreground self-center xl:inline">
        {selectedBasis === "cash"
          ? "Cash basis: recognized upon payment"
          : "Accrual basis: recognized when issued"}
      </span>
    </form>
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
    <form className="mb-6 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface-raised p-3.5">
      <Label className="space-y-1 text-xs font-normal text-muted-foreground">
        As of date
        <Input
          name="throughDate"
          type="date"
          defaultValue={throughDate}
          className="mt-1 w-40 text-foreground"
        />
      </Label>
      <Label className="space-y-1 text-xs font-normal text-muted-foreground">
        Compare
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
      </Label>
      {selectedCompareMode === "custom" && (
        <Label className="space-y-1 text-xs font-normal text-muted-foreground">
          Compare as of
          <Input
            name="compareThroughDate"
            type="date"
            defaultValue={compareThroughDate}
            className="mt-1 w-40 text-foreground"
          />
        </Label>
      )}
      <Button type="submit" variant="secondary">Update</Button>
    </form>
  );
}
