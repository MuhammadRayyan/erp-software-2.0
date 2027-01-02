"use client";

import { DetourLink } from "@/components/detour-link";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Callout } from "@/components/ui/callout";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import Link from "@/components/ui/link";
import { cn } from "@/lib/cn";
import { isDateOnly } from "@/core/dates";
import { countLabel, formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import type { FinalPay, Settlement } from "../services/end-of-service-service";
import { canMakeFinalPayslip, settlementAmounts } from "../settlement";
import { periodLabel } from "../payroll-periods";
import { finalPayDueOn } from "../payroll-rules";
import { setLaterText } from "../payroll-text";
import { serviceText } from "./end-of-service-text";
import { PaidTooMuchNotice } from "./paid-too-much";

/** Days typed instead of the ones known, as they stand in the page's address. */
export type TypedDays = { unpaid?: string; unused?: string };
type Line = { label: string; detail?: string; minor: number };
type Props = { businessId: string; currency: string; settlement: Settlement };

const daysError = (text: string) => (/^(\d{1,4}(\.\d{1,2})?)?$/.test(text.trim()) ? undefined : "Enter a number of days");
/** An emptied field is none, not "as it is known". */
const asked = (typed: string | null) => (typed === null ? undefined : typed.trim() || "0");

/**
 * What somebody gets as of a last working day: the very lines the final
 * payslip opens with, worked out by the server again whenever the day or the
 * days of leave change. Once there is a final payslip, that one is shown.
 */
export function EndOfServiceSettlement({ typed, ...props }: Props & { typed: TypedDays }) {
  const { businessId, currency, settlement } = props;
  return (
    <>
      <PaidTooMuchNotice businessId={businessId} currency={currency} entries={settlement.tooMuch} className="mb-5" />
      <OpenPayNotice {...props} />
      {settlement.final?.isDone ? <Settled {...props} final={settlement.final} /> : <ToSettle {...props} typed={typed} />}
    </>
  );
}

/** Pay that is neither in the lines below nor due yet: a payslip still a draft, or the last month without one. */
function OpenPayNotice({ businessId, currency, settlement: { open, pay } }: Props) {
  if (!open.length) return null;
  const base = `/b/${businessId}/payroll/payslips`;
  return (
    <Callout tone="warning" className="mb-5">
      <ul className="space-y-2">
        {open.map(({ period, netMinor, payslip }) => (
          <li key={payslip?.id ?? period} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="min-w-0">
              {payslip ? `${payslip.number}, ${periodLabel(period)}, is still a draft: ` : `${periodLabel(period)} is still to be paid: `}{formatMoney(netMinor, currency)}.
              {payslip && payslip.number === pay?.salaryDraft && " Post or delete it, then make the final payslip."}
            </span>
            <Button variant="secondary" size="sm" asChild><Link href={payslip ? `${base}/${payslip.id}` : `${base}?month=${period}`}>Open {payslip?.number ?? periodLabel(period)}</Link></Button>
          </li>
        ))}
      </ul>
    </Callout>
  );
}

const Columns = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">{children}</div>;

function Details({ currency, settlement, lastDay, children }: Omit<Props, "businessId"> & { lastDay?: string; children?: ReactNode }) {
  const { joiningDate, basicSalaryMinor } = settlement;
  return (
    <section aria-label="Details" className="rounded-lg border border-border bg-surface-raised p-5">
      <dl className="grid grid-cols-2 gap-4 text-sm">
        <div><dt className="text-xs text-muted-foreground">Joining date</dt><dd className="mt-1">{joiningDate ? formatDate(joiningDate) : "—"}</dd></div>
        <div>
          <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">Basic salary <InfoTip label="About Basic salary">Gratuity is worked out on the basic salary only, without allowances (UAE Labour Law, Article 51).</InfoTip></dt>
          <dd className="mt-1 tabular">{basicSalaryMinor ? formatMoney(basicSalaryMinor, currency) : "—"}</dd>
        </div>
        {lastDay && <div><dt className="text-xs text-muted-foreground">Last working day</dt><dd className="mt-1">{formatDate(lastDay)}</dd></div>}
      </dl>
      {children}
    </section>
  );
}

/** The lines and their total, and under it salary of earlier months not paid yet and the day all of it is due. `dueOn`: null once it is paid. */
function PayTable({ businessId, currency, settlement, lines, totalMinor, dueOn, pending, advancesLeftMinor = 0 }: Props & { lines: Line[]; totalMinor: number; dueOn: string | null; pending?: boolean; advancesLeftMinor?: number }) {
  const money = (minor: number) => formatMoney(minor, currency);
  return (
    <table className={cn("data-table mt-4 w-full", pending && "opacity-60")} aria-busy={pending}>
      <tbody>
        {lines.map((line, index) => (
          <tr key={index}><td>{line.label}{line.detail && <span className="block text-xs text-muted-foreground">{line.detail}</span>}</td><td className="money text-right">{money(line.minor)}</td></tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="font-semibold"><td>Total</td><td className={cn("money text-right", totalMinor < 0 && "text-danger")}>{money(totalMinor)}</td></tr>
        {advancesLeftMinor > 0 && <tr><td>Advances this does not reach</td><td className="money text-right">{money(advancesLeftMinor)}</td></tr>}
        {settlement.salaryDueMinor > 0 && <tr><td><Link href={`/b/${businessId}/payroll/employees/${settlement.id}?tab=payslips`} className="text-primary hover:underline">Salary still due from before</Link></td><td className="money text-right">{money(settlement.salaryDueMinor)}</td></tr>}
        {dueOn && <tr><td>Pay by</td><td className={cn("text-right", dueOn < getBusinessTodayIso() && "font-medium text-danger")}>{formatDate(dueOn)}</td></tr>}
      </tfoot>
    </table>
  );
}

const lineOf = ({ type, description, amountMinor }: { type: "earnings" | "deduction"; description: string; amountMinor: number }): Line => ({ label: description, minor: type === "deduction" ? -amountMinor : amountMinor });

function FinalPayslipLine({ businessId, final }: { businessId: string; final: NonNullable<Settlement["final"]> }) {
  const href = `/b/${businessId}/payroll/payslips/${final.id}`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="flex items-center gap-2 text-sm font-medium">Final payslip <Link href={href} className="tabular text-primary hover:underline">{final.number}</Link> <StatusBadge status={final.status} /></p>
      {final.status === "draft" && <Button size="sm" asChild><Link href={href}>Open</Link></Button>}
    </div>
  );
}

function Settled({ final, ...props }: Props & { final: NonNullable<Settlement["final"]> }) {
  const isPaid = final.status === "paid" && props.settlement.salaryDueMinor <= 0 && !props.settlement.open.length;
  return (
    <Columns>
      <Details {...props} lastDay={final.lastDay ?? undefined} />
      <section aria-label="Settlement" className="rounded-lg border border-border bg-surface-raised p-5">
        <FinalPayslipLine businessId={props.businessId} final={final} />
        <PayTable {...props} lines={final.lines.map(lineOf)} totalMinor={final.netMinor} dueOn={final.lastDay && !isPaid ? finalPayDueOn(final.lastDay) : null} />
      </section>
    </Columns>
  );
}

function ToSettle({ businessId, currency, settlement, typed }: Props & { typed: TypedDays }) {
  const { id, joiningDate, basicSalaryMinor, final } = settlement;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [lastDay, setLastDay] = useState(settlement.lastDay);
  const [typedUnpaid, setUnpaidDays] = useState(typed.unpaid ?? null);
  const [typedUnused, setUnusedDays] = useState(typed.unused ?? null);
  const unpaidDays = typedUnpaid ?? String(settlement.leave.unpaidDays ?? "");
  const unusedDays = typedUnused ?? String(settlement.leave.unusedDays ?? "");

  const problem = !isDateOnly(lastDay) ? "Enter the last working day."
    : joiningDate && lastDay < joiningDate ? "The last working day is before the joining date."
      : daysError(unpaidDays) ?? daysError(unusedDays);
  const [unpaid, unused] = [asked(typedUnpaid), asked(typedUnused)];
  const isShown = lastDay === settlement.lastDay && unpaid === typed.unpaid && unused === typed.unused;
  const days = { ...(unpaid === undefined ? {} : { unpaid }), ...(unused === undefined ? {} : { unused }) };
  const address = `/b/${businessId}/payroll/end-of-service/${id}?${new URLSearchParams({ lastDay, ...days })}`;
  useEffect(() => {
    if (problem || isShown) return;
    // Asked once typing pauses.
    const timer = setTimeout(() => startTransition(() => router.replace(address, { scroll: false })), 300);
    return () => clearTimeout(timer);
  }, [address, isShown, problem, router]);

  return (
    <Columns>
      <Details currency={currency} settlement={settlement}>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <FormField label="Last working day" htmlFor="lastDay" required className="sm:col-span-2"><Input id="lastDay" type="date" value={lastDay} onChange={(event) => setLastDay(event.target.value)} /></FormField>
          <FormField label="Unpaid leave days" htmlFor="unpaidDays" info="They do not count as service." error={daysError(unpaidDays)}><Input id="unpaidDays" inputMode="decimal" value={unpaidDays} onChange={(event) => setUnpaidDays(event.target.value)} /></FormField>
          <FormField label="Unused leave days" htmlFor="unusedDays" info="Paid out with the final salary, on the basic salary." error={daysError(unusedDays)}><Input id="unusedDays" inputMode="decimal" value={unusedDays} onChange={(event) => setUnusedDays(event.target.value)} /></FormField>
        </div>
      </Details>

      <section aria-label="Settlement" className="rounded-lg border border-border bg-surface-raised p-5">
        {final && <div className="mb-4 border-b border-border pb-4"><FinalPayslipLine businessId={businessId} final={final} /></div>}
        {settlement.status === "starting" && lastDay < joiningDate! ? <p className="text-sm">{settlement.name} starts on {formatDate(joiningDate)}.</p>
          : !joiningDate || !basicSalaryMinor ? (
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p>{!joiningDate && !basicSalaryMinor ? "The joining date and the salary are missing." : !joiningDate ? "The joining date is missing." : "No basic salary is set."}</p>
            <div className="flex gap-2">
              {!joiningDate && <Button permission="edit" asChild><DetourLink href={`/b/${businessId}/payroll/employees/${id}/edit`}>Edit employee</DetourLink></Button>}
              {!basicSalaryMinor && <Button permission="edit" variant={joiningDate ? "primary" : "secondary"} asChild><DetourLink href={`/b/${businessId}/payroll/employees/${id}?tab=salary`}>Set salary</DetourLink></Button>}
            </div>
          </div>
        ) : problem || !settlement.pay ? <p className="text-sm text-muted-foreground">{problem ?? "The last working day is before the joining date."}</p> : (
          <Calculation businessId={businessId} currency={currency} settlement={settlement} pay={settlement.pay} joiningDate={joiningDate} lastDay={lastDay} days={days} unpaidDays={Number(unpaidDays)} unusedDays={Number(unusedDays)} leaveUnknown={settlement.leave.unusedDays === null && typedUnused === null} pending={pending || !isShown} />
        )}
      </section>
    </Columns>
  );
}

function Calculation({ businessId, currency, settlement, pay, joiningDate, lastDay, days, unpaidDays, unusedDays, leaveUnknown, pending }: Props & {
  pay: FinalPay;
  joiningDate: string;
  lastDay: string;
  /** Typed ones, for the payslip's address. */
  days: TypedDays;
  unpaidDays: number;
  unusedDays: number;
  /** Nobody knows how much annual leave is left. */
  leaveUnknown: boolean;
  /** The figures of other days are on their way. */
  pending: boolean;
}) {
  const { id, gratuityEligible, gratuityPaid, setAsideMinor } = settlement;
  const money = (minor: number) => formatMoney(minor, currency);
  const { result, paidMinor } = settlementAmounts({ ...settlement, joiningDate }, { lastDay, unpaidDays, unusedDays });

  const gratuityDetail = [
    result.isCapped ? "Two years of basic salary, the most there is" : result.gratuityTier2Minor > 0 ? `First 5 years ${money(result.gratuityTier1Minor)}, 30 days a year after that ${money(result.gratuityTier2Minor)}` : "21 days of basic salary a year",
    paidMinor > 0 && `less ${money(paidMinor)} paid before`,
  ].filter(Boolean).join(", ");
  const lines = pay.lines.map((line) => ({ ...lineOf(line), detail: line.itemKind === "gratuity" ? gratuityDetail : undefined }));
  // Why there is none, for whoever looks for it.
  const none = pay.lines.some((line) => line.itemKind === "gratuity") ? null : !gratuityEligible ? "Not entitled" : gratuityPaid.settled || paidMinor > 0 ? `On payslips already: ${money(gratuityPaid.amount)}` : !result.eligibleForGratuity ? "Less than one year of service" : null;
  const payslip = new URLSearchParams({ employeeId: id, period: lastDay.slice(0, 7), date: lastDay, ...days, final: "1" });
  const label = <>Make final payslip <ArrowRight className="size-4" /></>;

  return (
    <>
      <p className="text-sm text-muted-foreground">{serviceText(joiningDate, lastDay)} of service{unpaidDays > 0 && `, ${countLabel(result.netServiceDays, "day")} counted`}</p>
      <PayTable businessId={businessId} currency={currency} settlement={settlement} pending={pending} advancesLeftMinor={pay.advancesLeftMinor} totalMinor={pay.netMinor} dueOn={pay.netMinor > 0 || settlement.salaryDueMinor > 0 ? finalPayDueOn(lastDay) : null} lines={[...lines, ...(none ? [{ label: "Gratuity", detail: none, minor: 0 }] : [])]} />
      {leaveUnknown && <p className="mt-3 text-sm text-muted-foreground">{setLaterText(settlement.leave.setLater)} Enter the unused days{settlement.leave.setLater ? "." : <>, or <DetourLink href={`/b/${businessId}/payroll/employees/${id}?tab=leave`} className="text-primary hover:underline">set the balance</DetourLink>.</>}</p>}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Set aside already <span className="money ml-1 text-foreground">{money(setAsideMinor)}</span></p>
        {canMakeFinalPayslip(settlement) && (pending ? <Button permission="create" disabled>{label}</Button>
          : <Button permission="create" asChild><DetourLink back="cancel" href={`/b/${businessId}/payroll/payslips/new?${payslip}`}>{label}</DetourLink></Button>)}
      </div>
    </>
  );
}
