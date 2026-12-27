"use client";

import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import Link from "@/components/ui/link";
import { Select } from "@/components/ui/select";
import { countLabel, formatMoney } from "@/core/format";
import { actionErrorMessage } from "@/lib/action-result";
import { amountOf, amountText } from "@/modules/payroll/components/money-text";
import { calculateUaeEosb, type EosbCalculationResult } from "@/modules/payroll/services/eosb-calculator";

export type EosbEmployee = { id: string; name: string; code: string | null; joiningDate: string | null; leavingDate: string | null; gratuityEligible: boolean; basicSalaryMinor: number; advanceBalanceMinor: number };

const days = (text: string) => Math.max(0, Number.parseInt(text, 10) || 0);

/** Gratuity and unused leave as of a last working day, worked out while typing; the final payslip starts from it. */
export function EosbClient({ businessId, employees, initialEmployeeId, currency, minorUnit, today }: {
  businessId: string;
  employees: EosbEmployee[];
  initialEmployeeId: string;
  currency: string;
  minorUnit: number;
  today: string;
}) {
  const start = (id: string) => {
    const employee = employees.find((row) => row.id === id);
    return { employeeId: employee?.id ?? "", joiningDate: employee?.joiningDate ?? "", lastDay: employee?.leavingDate ?? today, basic: amountText(employee?.basicSalaryMinor, minorUnit), unpaidDays: "", leaveDays: "" };
  };
  const [values, setValues] = useState(() => start(initialEmployeeId));
  const set = (patch: Partial<typeof values>) => setValues((current) => ({ ...current, ...patch }));
  const money = (minor: number) => formatMoney(minor, currency, minorUnit);
  const employee = employees.find((row) => row.id === values.employeeId);

  let result: EosbCalculationResult | null = null;
  let problem = "";
  const basicSalaryMinor = amountOf(values.basic, minorUnit);
  if (values.joiningDate && values.lastDay && basicSalaryMinor > 0) {
    try {
      result = calculateUaeEosb({ joiningDate: values.joiningDate, terminationDate: values.lastDay, basicSalaryMinor, unpaidLeaveDays: days(values.unpaidDays), unusedLeaveDays: days(values.leaveDays) });
    } catch (error) {
      problem = actionErrorMessage(error, "Check the dates.");
    }
  }
  // UAE and GCC nationals and staff in a savings scheme get no gratuity (the tick box on the employee).
  const entitled = employee?.gratuityEligible ?? true;
  const gratuityMinor = result && entitled ? result.gratuityMinor : 0;
  const row = (label: string, detail: string, minor: number) => (
    <tr key={label}><td>{label}<span className="ml-2 text-xs text-muted-foreground">{detail}</span></td><td className="money text-right">{money(minor)}</td></tr>
  );

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[1fr_1.4fr]">
      <section aria-label="Details" className="grid gap-5 sm:grid-cols-2">
        <FormField label="Employee" htmlFor="employee" className="sm:col-span-2">
          <Select id="employee" searchable value={values.employeeId} onValueChange={(id) => setValues(start(id))} options={[{ value: "", label: "Any" }, ...employees.map((entry) => ({ value: entry.id, label: entry.name, description: entry.code ?? undefined }))]} />
        </FormField>
        <FormField label="Joining date" htmlFor="joiningDate" required><Input id="joiningDate" type="date" value={values.joiningDate} onChange={(event) => set({ joiningDate: event.target.value })} /></FormField>
        <FormField label="Last working day" htmlFor="lastDay" required><Input id="lastDay" type="date" value={values.lastDay} onChange={(event) => set({ lastDay: event.target.value })} /></FormField>
        <FormField label={`Basic salary (${currency})`} htmlFor="basic" required info="Gratuity is worked out on the basic salary only, without allowances (UAE Labour Law, Article 51)." className="sm:col-span-2">
          <Input id="basic" inputMode="decimal" className="money" value={values.basic} onChange={(event) => set({ basic: event.target.value })} />
        </FormField>
        <FormField label="Unpaid leave days" htmlFor="unpaidDays" info="Not counted as service."><Input id="unpaidDays" inputMode="numeric" value={values.unpaidDays} onChange={(event) => set({ unpaidDays: event.target.value })} /></FormField>
        <FormField label="Unused leave days" htmlFor="leaveDays" info="Paid out with the final salary, on the basic salary."><Input id="leaveDays" inputMode="numeric" value={values.leaveDays} onChange={(event) => set({ leaveDays: event.target.value })} /></FormField>
      </section>

      <section aria-label="Result" className="rounded-lg border border-border bg-surface-raised p-5">
        {!result ? <p className="text-sm text-muted-foreground">{problem || "Enter the dates and the basic salary."}</p> : (
          <>
            <p className="text-sm text-muted-foreground">{result.durationSummary.formatted} of service, {countLabel(result.netServiceDays, "day")} counted</p>
            <table className="data-table mt-4 w-full">
              <tbody>
                {!entitled ? row("Gratuity", "not entitled", 0) : !result.eligibleForGratuity && row("Gratuity", "less than one year of service", 0)}
                {entitled && result.eligibleForGratuity && row("First 5 years", "21 days of basic salary a year", result.gratuityTier1Minor)}
                {entitled && result.gratuityTier2Minor > 0 && row("After 5 years", "30 days a year", result.gratuityTier2Minor)}
                {entitled && result.isCapped && row("Limit", "two years of basic salary", result.gratuityMinor - result.uncappedGratuityMinor)}
                {result.leaveEncashmentMinor > 0 && row("Unused leave", countLabel(result.unusedLeaveDays, "day"), result.leaveEncashmentMinor)}
              </tbody>
              <tfoot><tr className="font-semibold"><td>Total</td><td className="money text-right">{money(gratuityMinor + result.leaveEncashmentMinor)}</td></tr></tfoot>
            </table>
            {employee && employee.advanceBalanceMinor > 0 && <p className="mt-3 text-sm text-muted-foreground">{money(employee.advanceBalanceMinor)} of advances is still owed. The final payslip takes it back.</p>}
            {employee && (
              <div className="mt-5 flex justify-end">
                <Button permission="create" asChild>
                  <Link href={`/b/${businessId}/payroll/payslips/new?${new URLSearchParams({ employeeId: employee.id, period: values.lastDay.slice(0, 7), date: values.lastDay, gratuity: String(gratuityMinor), leave: String(result.leaveEncashmentMinor), final: "1" })}`}>
                    Make the final payslip <ArrowRight className="size-4" />
                  </Link>
                </Button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
