"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { Calculator, ArrowRight, ShieldCheck, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { EmptyState } from "@/components/empty-state";
import { formatMoney, getBusinessTodayIso, getCurrencyMinorUnit, minorToDecimalString } from "@/core/format";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { useTableDensity } from "@/components/use-table-density";
import { type EmployeeRecord } from "@/modules/payroll/services/payroll-service";
import { calculateUaeEosb, type EosbCalculationResult } from "@/modules/payroll/services/eosb-calculator";
import { InfoTip } from "@/components/ui/info-tip";
import { actionErrorMessage } from "@/lib/action-result";

interface EosbClientProps {
  businessId: string;
  employees: EmployeeRecord[];
  currency?: string;
}

export function EosbClient({ businessId, employees, currency = "AED" }: EosbClientProps) {
  const { density } = useTableDensity(businessId);
  const today = getBusinessTodayIso();
  const minorUnit = getCurrencyMinorUnit(currency);

  const [selectedEmpId, setSelectedEmpId] = useState<string>("");
  const [joiningDate, setJoiningDate] = useState<string>("");
  const [terminationDate, setTerminationDate] = useState<string>(today);
  const [basicSalaryAED, setBasicSalaryAED] = useState<string>("");
  const [unpaidLeaveDays, setUnpaidLeaveDays] = useState<string>("0");
  const [unusedLeaveDays, setUnusedLeaveDays] = useState<string>("0");

  const [calculation, setCalculation] = useState<EosbCalculationResult | null>(null);
  const [calcError, setCalcError] = useState<string | null>(null);

  const handleEmployeeSelect = (empId: string) => {
    setSelectedEmpId(empId);
    setCalculation(null);
    setCalcError(null);
    if (!empId) {
      setJoiningDate("");
      setBasicSalaryAED("");
      return;
    }

    const emp = employees.find((e) => e.id === empId);
    setJoiningDate(emp?.joiningDate || "");
    setBasicSalaryAED(emp?.basicSalaryMinor ? minorToDecimalString(emp.basicSalaryMinor, currency) : "");
  };

  const handleCalculate = (e: React.FormEvent) => {
    e.preventDefault();
    setCalcError(null);

    if (!joiningDate || !terminationDate) {
      setCalcError("Please enter both joining date and termination date.");
      return;
    }

    let basicMinor = 0;
    try {
      basicMinor = basicSalaryAED.trim()
        ? parseCurrencyAmountToMinor(basicSalaryAED, minorUnit, "Basic salary")
        : 0;
    } catch (err) {
      setCalcError(err instanceof Error ? err.message : "Enter a valid basic salary amount.");
      setCalculation(null);
      return;
    }
    if (basicMinor <= 0) {
      setCalcError("Please enter a valid basic salary amount greater than zero.");
      return;
    }

    try {
      const result = calculateUaeEosb({
        joiningDate,
        terminationDate,
        basicSalaryMinor: basicMinor,
        unpaidLeaveDays: parseInt(unpaidLeaveDays) || 0,
        unusedLeaveDays: parseInt(unusedLeaveDays) || 0,
      });
      setCalculation(result);
    } catch (err: unknown) {
      setCalcError(actionErrorMessage(err, "Could not calculate the gratuity. Check the dates and amounts."));
      setCalculation(null);
    }
  };

  const getFinalPayslipUrl = () => {
    if (!calculation) return "#";
    const params = new URLSearchParams();
    if (selectedEmpId) params.set("employeeId", selectedEmpId);
    params.set("gratuityAED", minorToDecimalString(calculation.gratuityMinor, currency));
    if (calculation.leaveEncashmentMinor > 0) {
      params.set("leaveEncashmentAED", minorToDecimalString(calculation.leaveEncashmentMinor, currency));
    }
    params.set("periodDescription", `Final settlement (${calculation.durationSummary.years} yrs service)`);
    return `/b/${businessId}/payroll/payslips/new?${params.toString()}`;
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Column: Calculation Parameters Form */}
      <div className="lg:col-span-5 rounded-lg border border-border bg-surface-raised p-5 space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <Calculator className="size-5 text-primary" />
          <div>
            <h3 className="text-sm font-semibold text-foreground">Calculation parameters</h3>
            <p className="text-xs text-muted-foreground">UAE Federal Decree-Law No. 33 of 2021</p>
          </div>
        </div>

        {calcError && (
          <Callout tone="danger" icon={AlertCircle} role="alert">
            {calcError}
          </Callout>
        )}

        <form onSubmit={handleCalculate} className="space-y-3.5">
          <div className="space-y-1.5">
            <Label htmlFor="employee">Select employee (optional pre-fill)</Label>
            <Select searchable
              id="employee"
              ariaLabel="Select employee (optional pre-fill)"
              value={selectedEmpId}
              onValueChange={handleEmployeeSelect}
              options={[
                { value: "", label: "-- Choose employee to auto-fill --" },
                ...employees.map((e) => ({ value: e.id, label: `${e.name} ${e.code ? `(${e.code})` : ""}` })),
              ]}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="joiningDate" className="text-xs" required>Joining date</Label>
              <Input
                id="joiningDate"
                type="date"
                value={joiningDate}
                onChange={(e) => setJoiningDate(e.target.value)}
                required
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="terminationDate" className="text-xs" required>Last working day</Label>
              <Input
                id="terminationDate"
                type="date"
                value={terminationDate}
                onChange={(e) => setTerminationDate(e.target.value)}
                required
                className="h-8 text-xs"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="basicSalary" className="text-xs" required>Last monthly basic salary ({currency})</Label>
              <InfoTip label="About basic salary">Gratuity (UAE Labour Law, Article 51) is calculated on the basic salary only, without allowances.</InfoTip>
            </div>
            <Input
              id="basicSalary"
              type="number"
              step={minorUnit === 0 ? "1" : (1 / 10 ** minorUnit).toFixed(minorUnit)}
              min="0"
              value={basicSalaryAED}
              onChange={(e) => setBasicSalaryAED(e.target.value)}
              placeholder="e.g. 10000.00"
              required
              className="h-8 text-xs font-medium"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5">
              <Label htmlFor="unpaidLeave" className="text-xs">Unpaid leave days</Label>
              <Input
                id="unpaidLeave"
                type="number"
                min="0"
                value={unpaidLeaveDays}
                onChange={(e) => setUnpaidLeaveDays(e.target.value)}
                placeholder="0"
                className="h-8 text-xs"
              />
              <p className="text-[10px] text-muted-foreground">Excluded from service period</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="unusedLeave" className="text-xs">Unused leave days</Label>
              <Input
                id="unusedLeave"
                type="number"
                min="0"
                value={unusedLeaveDays}
                onChange={(e) => setUnusedLeaveDays(e.target.value)}
                placeholder="0"
                className="h-8 text-xs"
              />
              <p className="text-[10px] text-muted-foreground">Article 29 leave encashment</p>
            </div>
          </div>

          <Button type="submit" className="w-full mt-2 h-9">
            Calculate statutory EOSB
          </Button>
        </form>
      </div>

      {/* Right Column: Statutory Breakdown Card */}
      <div className="lg:col-span-7 space-y-4">
        {calculation ? (
          <div className="rounded-lg border border-border bg-surface-raised p-6 shadow-sm space-y-6">
            <div className="flex justify-between items-start border-b border-border pb-4">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Statutory computation summary
                </span>
                <h3 className="text-lg font-bold text-foreground mt-0.5">
                  End of service settlement
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={calculation.eligibleForGratuity ? "success" : "neutral"} className="text-xs">
                  {calculation.eligibleForGratuity ? "Eligible (1+ year)" : "Ineligible (<1 year)"}
                </Badge>
              </div>
            </div>

            {/* Service Duration Details */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs bg-surface-muted p-4 rounded-md border border-border/50">
              <div>
                <span className="text-muted-foreground block">Continuous service</span>
                <span className="font-semibold text-foreground text-sm">
                  {calculation.durationSummary.formatted}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground block">Net service days</span>
                <span className="font-semibold text-foreground text-sm">
                  {calculation.netServiceDays.toLocaleString()} days
                </span>
              </div>
              <div>
                <span className="text-muted-foreground block">Daily basic wage</span>
                <span className="font-semibold text-foreground text-sm">
                  {formatMoney(calculation.dailyWageMinor, currency)}
                </span>
              </div>
            </div>

            {/* Gratuity Calculation Breakdown Table */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Article 51 severance gratuity & settlement breakdown
              </h4>
              <div className="data-panel overflow-hidden">
                <table className="data-table w-full" data-density={density}>
                  <thead>
                    <tr>
                      <th>Tier / statutory component</th>
                      <th>Service basis</th>
                      <th className="col-numeric text-right!">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>
                        <div className="font-medium text-foreground">First 5 years (tier 1)</div>
                        <div className="text-xs text-muted-foreground">
                          Service up to 5 years computed at 21 days&apos; basic wage per year
                        </div>
                      </td>
                      <td className="text-xs text-muted-foreground">
                        21 days / year
                      </td>
                      <td className="money text-right font-medium text-foreground">
                        {formatMoney(calculation.gratuityTier1Minor, currency)}
                      </td>
                    </tr>

                    {calculation.yearsOfService > 5 && (
                      <tr>
                        <td>
                          <div className="font-medium text-foreground">Additional service (tier 2)</div>
                          <div className="text-xs text-muted-foreground">
                            Service exceeding 5 years computed at 30 days&apos; basic wage per year
                          </div>
                        </td>
                        <td className="text-xs text-muted-foreground">
                          30 days / year
                        </td>
                        <td className="money text-right font-medium text-foreground">
                          {formatMoney(calculation.gratuityTier2Minor, currency)}
                        </td>
                      </tr>
                    )}

                    {calculation.unusedLeaveDays > 0 && (
                      <tr>
                        <td>
                          <div className="font-medium text-foreground">Article 29 annual leave encashment</div>
                          <div className="text-xs text-muted-foreground">
                            {calculation.unusedLeaveDays} days unused leave balance
                          </div>
                        </td>
                        <td className="text-xs text-muted-foreground">
                          {calculation.unusedLeaveDays} days × {formatMoney(calculation.dailyWageMinor, currency)}
                        </td>
                        <td className="money text-right font-medium text-foreground">
                          {formatMoney(calculation.leaveEncashmentMinor, currency)}
                        </td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-border-strong bg-surface font-semibold">
                      <td colSpan={2} className="text-foreground">
                        Total statutory gratuity
                        {calculation.isCapped && (
                          <span className="text-xs text-danger ml-2 font-normal">
                            (Capped at 24 months basic salary: {formatMoney(calculation.maxCapMinor, currency)})
                          </span>
                        )}
                      </td>
                      <td className="money text-right font-bold text-foreground">
                        {formatMoney(calculation.gratuityMinor, currency)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            {/* Total Settlement Box */}
            <div className="rounded-lg bg-primary/10 border border-primary/20 p-5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <div>
                <div className="text-xs font-semibold text-primary uppercase tracking-wide">
                  Total final settlement amount
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  End of service gratuity + leave encashment
                </div>
              </div>
              <div className="text-2xl font-black text-primary">
                {formatMoney(calculation.totalSettlementMinor, currency)}
              </div>
            </div>

            {/* One-click Action to Create Final Payslip */}
            <div className="pt-2 flex justify-end">
              <Button permission="create" asChild className="h-10">
                <Link href={getFinalPayslipUrl()}>
                  <span>Create final payslip with gratuity</span>
                  <ArrowRight className="size-4 ml-2" />
                </Link>
              </Button>
            </div>
          </div>
        ) : (
          <EmptyState
            icon={<ShieldCheck className="mx-auto mb-3 size-8 text-muted-foreground" aria-hidden />}
            title="UAE labor law compliance engine"
            description="Enter employee joining and end dates on the left to compute Article 51 severance gratuity and Article 29 leave encashment with zero manual guesswork."
          />
        )}
      </div>
    </div>
  );
}
