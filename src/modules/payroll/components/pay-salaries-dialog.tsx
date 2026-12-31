"use client";

import { DetourLink } from "@/components/detour-link";
import { Fragment, useState } from "react";
import { useRouter } from "next/navigation";
import { AskApprover } from "@/components/documents/ask-approver";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { countLabel, formatMoney } from "@/core/format";
import { toast } from "@/lib/toast";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { paySalariesAction } from "../actions/payroll-actions";
import { PAY_METHOD_LABELS, PAY_METHODS, type PayMethod } from "../payroll-input";
import { closedDateText, openDate, periodLabel } from "../payroll-periods";
import type { MonthRow } from "../services/payroll-month-service";
import { saveAnswer } from "@/lib/action-result";

/**
 * Pays what is left of a month in full. WPS, transfers and cash are a payment
 * each, because they leave from different accounts and only one of them goes
 * into the bank's salary file.
 */
export function PaySalariesDialog({ businessId, period, rows, currency, minorUnit, today, lockDate, bankAccounts, usualAccounts, unpaidInMonth, leftOut, approvalLimit, onClose, onDone }: {
  businessId: string;
  period: string;
  rows: MonthRow[];
  currency: string;
  minorUnit: number;
  today: string;
  /** The books are closed up to this day. */
  lockDate: string | null;
  bankAccounts: { value: string; label: string; isCash: boolean }[];
  /** What each way of paying starts with. */
  usualAccounts: Record<PayMethod, string>;
  /** All of the month still to be paid, also what the list does not show. */
  unpaidInMonth: MonthRow[];
  /** Not paid along: they pay days after the last working day. */
  leftOut: MonthRow[];
  /** From this total on the person can only save drafts; null: never. */
  approvalLimit: number | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const router = useRouter();
  const [date, setDate] = useState(openDate(today, today, lockDate));
  const [accounts, setAccounts] = useState(usualAccounts);
  /** WPS pays from a bank account in the company's name, never from the cash box. */
  const choices = (method: PayMethod) => (method === "wps" ? bankAccounts.filter((account) => !account.isCash) : bankAccounts).map(({ value, label }) => ({ value, label }));
  const [skipped, setSkipped] = useState<Set<PayMethod>>(new Set());
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const base = `/b/${businessId}/payroll/payments`;
  const groups = PAY_METHODS.map((method) => ({ method, rows: rows.filter((row) => row.payMethod === method) })).filter((group) => group.rows.length);
  const chosen = groups.filter((group) => !skipped.has(group.method));
  const totalOf = (list: MonthRow[]) => list.reduce((sum, row) => sum + row.toPayMinor, 0);

  const total = totalOf(chosen.flatMap((group) => group.rows));
  const needsApproval = reachesApprovalLimit(approvalLimit, total);

  // An address holds only so many payslips: more than that can be changed when it is the whole month of this way of paying.
  const formHref = (group: (typeof groups)[number]) => {
    const isAll = group.rows.length === unpaidInMonth.filter((row) => row.payMethod === group.method).length;
    if (group.rows.length > 100 && !isAll) return null;
    return `${base}/new?${new URLSearchParams({ ...(group.rows.length > 100 ? { month: period, method: group.method } : { payslips: group.rows.map((row) => row.payslip!.id).join(",") }), date, account: accounts[group.method] ?? "" })}`;
  };
  // Somebody with two payslips (a final one) is one person.
  const lacking = [...new Map(chosen.flatMap((group) => group.rows.filter((row) => row.lacksWpsDetails)).map((row) => [row.employeeId, row])).values()];

  async function save() {
    setError("");
    const missing = chosen.find((group) => !accounts[group.method]);
    if (missing) return setError(choices(missing.method).length ? `Choose the account for ${PAY_METHOD_LABELS[missing.method]}.` : "WPS is paid from a bank account. Add yours under Bank & cash first.");
    setSaving(true);
    const result = await saveAnswer(paySalariesAction(businessId, { date, groups: chosen.map((group) => ({ bankAccountId: accounts[group.method], lines: group.rows.map((row) => ({ payslipId: row.payslip!.id, amountMinor: row.toPayMinor })) })) }, needsApproval ? "draft" : "post"));
    if (result.error || !result.ids) {
      setSaving(false);
      return setError(result.error ?? "The salaries could not be paid.");
    }
    // Paid: the button stays off until the next page is there, or a second click would pay again.
    if (needsApproval) return router.push(result.ids.length > 1 ? `${base}?status=draft` : `${base}/${result.ids[0]}?notice=Draft saved`);
    // The bank wants the WPS file next; it is made on that payment.
    const wps = chosen.findIndex((group) => group.method === "wps");
    if (wps >= 0) return router.push(`${base}/${result.ids[wps]}?notice=${encodeURIComponent(result.ids.length > 1 ? `${result.ids.length} payments posted` : "Payment posted")}`);
    toast.success(result.ids.length > 1 ? `${result.ids.length} payments posted` : "Payment posted");
    onDone();
  }

  return (
    <DialogRoot open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl" aria-describedby={undefined}>
        <DialogTitle>Pay {periodLabel(period)}</DialogTitle>
        <div className="mt-5 space-y-4">
          <FormField label="Date" htmlFor="pay-date" required error={closedDateText(date, lockDate)}><Input id="pay-date" type="date" className="w-44" value={date} onChange={(event) => setDate(event.target.value)} /></FormField>
          <div className="data-panel overflow-x-auto">
            <table className="data-table">
              <thead><tr>{groups.length > 1 && <th className="w-9"><span className="sr-only">Pay</span></th>}<th>Paid by</th><th className="text-right!">Amount</th><th className="w-52">Paid from</th></tr></thead>
              <tbody>
                {groups.map((group) => (
                  <tr key={group.method} data-pay-group={group.method}>
                    {groups.length > 1 && <td><Checkbox aria-label={`Pay by ${PAY_METHOD_LABELS[group.method]}`} checked={!skipped.has(group.method)} onCheckedChange={(on) => setSkipped((current) => { const next = new Set(current); if (on) next.delete(group.method); else next.add(group.method); return next; })} /></td>}
                    <td>
                      {PAY_METHOD_LABELS[group.method]}
                      <span className="block text-xs text-muted-foreground">
                        {countLabel(group.rows.length, "payslip")}{formHref(group) && <> · <DetourLink back="cancel" href={formHref(group)!} className="text-primary hover:underline">Change amounts</DetourLink></>}
                      </span>
                    </td>
                    <td className="money text-right font-medium">{formatMoney(totalOf(group.rows), currency, minorUnit)}</td>
                    <td><Select size="sm" ariaLabel={`Account for ${PAY_METHOD_LABELS[group.method]}`} value={accounts[group.method] ?? ""} onValueChange={(id) => setAccounts((current) => ({ ...current, [group.method]: id }))} options={choices(group.method)} placeholder="Choose an account" disabled={skipped.has(group.method)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {lacking.length > 0 && (
            <Callout tone="warning">
              The WPS file can&apos;t be made until the bank details of {lacking.slice(0, 4).map((row, index) => <Fragment key={row.employeeId}>{index > 0 && (index === lacking.length - 1 ? " and " : ", ")}<DetourLink back="resume" href={`/b/${businessId}/payroll/employees/${row.employeeId}/edit`} className="font-medium underline">{row.name}</DetourLink></Fragment>)}{lacking.length > 4 && ` and ${lacking.length - 4} more`} are complete.
            </Callout>
          )}
          {leftOut.length > 0 && <Callout tone="warning"><ul className="space-y-1">{leftOut.slice(0, 5).map((row) => <li key={row.id}><span className="font-medium">{row.name}, left out:</span> {row.note}</li>)}</ul>{leftOut.length > 5 && <p className="mt-1">And {leftOut.length - 5} more.</p>}</Callout>}
          <FormError message={error} />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button press variant="ghost" onClick={onClose}>Cancel</Button>
          {needsApproval && <AskApprover />}
          <Button press loading={saving} disabled={!chosen.length} onClick={() => void save()}>{needsApproval ? "Save draft" : <>Pay <span className="money">{formatMoney(total, currency, minorUnit)}</span></>}</Button>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
