"use client";

import { DetourLink } from "@/components/detour-link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { isDateOnly } from "@/core/dates";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import type { Settlement } from "../services/end-of-service-service";
import { settlementAmounts } from "../settlement";
import { serviceText } from "./end-of-service-text";

type Line = { label: string; detail?: string; minor: number };

const daysError = (text: string) => (/^(\d{1,4}(\.\d{1,2})?)?$/.test(text.trim()) ? undefined : "Enter a number of days");

/**
 * What somebody gets as of a last working day; the final payslip works it out
 * the same way. Another day asks the server again, because the basic salary and
 * the leave left go by it; days typed by hand stay.
 */
export function EndOfServiceSettlement({ businessId, currency, settlement }: { businessId: string; currency: string; settlement: Settlement }) {
  const { id, joiningDate, basicSalaryMinor } = settlement;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [lastDay, setLastDay] = useState(settlement.lastDay);
  const [typedUnpaid, setUnpaidDays] = useState<string | null>(null);
  const [typedUnused, setUnusedDays] = useState<string | null>(null);
  const unpaidDays = typedUnpaid ?? String(settlement.leave.unpaidDays ?? "");
  const unusedDays = typedUnused ?? String(settlement.leave.unusedDays ?? "");
  const chooseDay = (day: string) => {
    setLastDay(day);
    if (isDateOnly(day) && (!joiningDate || day >= joiningDate)) startTransition(() => router.replace(`/b/${businessId}/payroll/end-of-service/${id}?lastDay=${day}`, { scroll: false }));
  };

  const problem = !isDateOnly(lastDay) ? "Enter the last working day."
    : joiningDate && lastDay < joiningDate ? "The last working day is before the joining date."
      : daysError(unpaidDays) ?? daysError(unusedDays);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <section aria-label="Details" className="rounded-lg border border-border bg-surface-raised p-5">
        <dl className="grid grid-cols-2 gap-4 text-sm">
          <div><dt className="text-xs text-muted-foreground">Joining date</dt><dd className="mt-1">{joiningDate ? formatDate(joiningDate) : "—"}</dd></div>
          <div>
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">Basic salary <InfoTip label="About Basic salary">Gratuity is worked out on the basic salary only, without allowances (UAE Labour Law, Article 51).</InfoTip></dt>
            <dd className="mt-1 tabular">{basicSalaryMinor ? formatMoney(basicSalaryMinor, currency) : "—"}</dd>
          </div>
        </dl>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <FormField label="Last working day" htmlFor="lastDay" required className="sm:col-span-2"><Input id="lastDay" type="date" value={lastDay} onChange={(event) => chooseDay(event.target.value)} /></FormField>
          <FormField label="Unpaid leave days" htmlFor="unpaidDays" info="They do not count as service." error={daysError(unpaidDays)}><Input id="unpaidDays" inputMode="decimal" value={unpaidDays} onChange={(event) => setUnpaidDays(event.target.value)} /></FormField>
          <FormField label="Unused leave days" htmlFor="unusedDays" info="Paid out with the final salary, on the basic salary." error={daysError(unusedDays)}><Input id="unusedDays" inputMode="decimal" value={unusedDays} onChange={(event) => setUnusedDays(event.target.value)} /></FormField>
        </div>
      </section>

      <section aria-label="Settlement" className="rounded-lg border border-border bg-surface-raised p-5">
        {!joiningDate || !basicSalaryMinor ? (
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p>{!joiningDate && !basicSalaryMinor ? "The joining date and the salary are missing." : !joiningDate ? "The joining date is missing." : "No basic salary is set."}</p>
            <div className="flex gap-2">
              {!joiningDate && <Button permission="edit" asChild><DetourLink href={`/b/${businessId}/payroll/employees/${id}/edit`}>Edit employee</DetourLink></Button>}
              {!basicSalaryMinor && <Button permission="edit" variant={joiningDate ? "primary" : "secondary"} asChild><DetourLink href={`/b/${businessId}/payroll/employees/${id}?tab=salary`}>Set salary</DetourLink></Button>}
            </div>
          </div>
        ) : problem ? <p className="text-sm text-muted-foreground">{problem}</p> : (
          <Calculation businessId={businessId} currency={currency} settlement={settlement} joiningDate={joiningDate} lastDay={lastDay} unpaidLeaveDays={Number(unpaidDays)} unusedLeaveDays={Number(unusedDays)} leaveUnknown={settlement.leave.unusedDays === null && typedUnused === null} pending={pending} />
        )}
      </section>
    </div>
  );
}

function Calculation({ businessId, currency, settlement, joiningDate, lastDay, unpaidLeaveDays, unusedLeaveDays, leaveUnknown, pending }: {
  businessId: string;
  currency: string;
  settlement: Settlement;
  joiningDate: string;
  lastDay: string;
  unpaidLeaveDays: number;
  unusedLeaveDays: number;
  /** Nobody knows how much annual leave is left. */
  leaveUnknown: boolean;
  /** The figures of another day are on their way. */
  pending: boolean;
}) {
  const { id, gratuityEligible, gratuityPaid, advancesMinor, setAsideMinor, status } = settlement;
  const money = (minor: number) => formatMoney(minor, currency);
  const { result, paidMinor, totalMinor } = settlementAmounts({ ...settlement, joiningDate }, { lastDay, unpaidDays: unpaidLeaveDays, unusedDays: unusedLeaveDays });

  const gratuity: Line[] = !gratuityEligible ? [{ label: "Gratuity", detail: "not entitled", minor: 0 }]
    : gratuityPaid.settled ? [{ label: "Gratuity", detail: `${money(gratuityPaid.amount)} is paid already`, minor: 0 }]
      : !result.eligibleForGratuity ? [{ label: "Gratuity", detail: "less than one year of service", minor: 0 }]
        : [
          { label: "First 5 years", detail: "21 days of basic salary a year", minor: result.gratuityTier1Minor },
          ...(result.gratuityTier2Minor > 0 ? [{ label: "After 5 years", detail: "30 days a year", minor: result.gratuityTier2Minor }] : []),
          ...(result.isCapped ? [{ label: "Limit", detail: "two years of basic salary", minor: result.gratuityMinor - result.uncappedGratuityMinor }] : []),
          ...(paidMinor > 0 ? [{ label: "Gratuity paid before", minor: -paidMinor }] : []),
        ];
  const lines: Line[] = [
    ...gratuity,
    ...(unusedLeaveDays > 0 ? [{ label: "Unused leave", detail: countLabel(unusedLeaveDays, "day"), minor: result.leaveEncashmentMinor }] : []),
    ...(advancesMinor > 0 ? [{ label: "Advances still owed", minor: -advancesMinor }] : []),
  ];
  const payslip = new URLSearchParams({ employeeId: id, period: lastDay.slice(0, 7), date: lastDay, unpaid: String(unpaidLeaveDays), unused: String(unusedLeaveDays), final: "1" });

  return (
    <>
      <p className="text-sm text-muted-foreground">{serviceText(joiningDate, lastDay)} of service{unpaidLeaveDays > 0 && `, ${countLabel(result.netServiceDays, "day")} counted`}</p>
      <table className={pending ? "data-table mt-4 w-full opacity-60" : "data-table mt-4 w-full"} aria-busy={pending}>
        <tbody>
          {lines.map((line) => (
            <tr key={line.label}><td>{line.label}{line.detail && <span className="ml-2 text-xs text-muted-foreground">{line.detail}</span>}</td><td className="money text-right">{money(line.minor)}</td></tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <td><span className="inline-flex items-center gap-1.5">Total <InfoTip label="About Total">The final payslip also pays the salary up to the last working day, if it is not paid yet.</InfoTip></span></td>
            <td className="money text-right">{money(totalMinor)}</td>
          </tr>
        </tfoot>
      </table>
      {leaveUnknown && <p className="mt-3 text-sm text-muted-foreground">Annual leave left is not known. Enter the unused days, or <DetourLink href={`/b/${businessId}/payroll/employees/${id}?tab=leave`} className="text-primary hover:underline">set the balance</DetourLink>.</p>}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Set aside already <span className="money ml-1 text-foreground">{money(setAsideMinor)}</span></p>
        <Button permission="create" variant={status === "settled" ? "secondary" : "primary"} asChild>
          <DetourLink back="cancel" href={`/b/${businessId}/payroll/payslips/new?${payslip}`}>Make final payslip <ArrowRight className="size-4" /></DetourLink>
        </Button>
      </div>
    </>
  );
}
