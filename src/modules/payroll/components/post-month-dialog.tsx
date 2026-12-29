"use client";

import { useEffect, useState } from "react";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { countLabel, formatMoney } from "@/core/format";
import { toast } from "@/lib/toast";
import { previewMonthGratuityAction, savePayrollMonthAction } from "../actions/payroll-actions";
import { heldBeforeText } from "./end-of-service-text";
import { closedDateText, periodLabel } from "../payroll-periods";
import type { GratuityToSetAside, MonthRow } from "../services/payroll-month-service";
import { saveAnswer } from "@/lib/action-result";

/** The last look before payslips are posted: how many, how much, and what to check. */
export function PostMonthDialog({ businessId, period, date: offered, lockDate, rows, leftOut, withoutSalary, currency, minorUnit, setsGratuityAside, onClose, onDone }: {
  businessId: string;
  period: string;
  date: string;
  /** The books are closed up to this day. */
  lockDate: string | null;
  rows: MonthRow[];
  /** Not posted along: their deductions are more than the pay. */
  leftOut: MonthRow[];
  /** Left out: they have no salary and nothing was typed for them. */
  withoutSalary: string[];
  currency: string;
  minorUnit: number;
  setsGratuityAside: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [date, setDate] = useState(offered);
  const [aside, setAside] = useState(setsGratuityAside);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [gratuity, setGratuity] = useState<GratuityToSetAside | null>(null);
  const toCheck = rows.filter((row) => row.note);
  const money = (minor: number) => formatMoney(minor, currency, minorUnit);
  useEffect(() => {
    let left = false;
    void previewMonthGratuityAction(businessId, period).then((result) => { if (!left) setGratuity(result.gratuity); });
    return () => { left = true; };
  }, [businessId, period]);
  const canSetAside = gratuity !== null && !gratuity.blocked && gratuity.amountMinor !== 0;

  async function save() {
    setError("");
    setSaving(true);
    const result = await saveAnswer(savePayrollMonthAction(businessId, { period, date, setGratuityAside: aside && canSetAside, rows: rows.map(({ id, isExtra, employeeId, netMinor }) => ({ employeeId, netMinor, ...(isExtra ? { payslipId: id } : {}) })) }));
    setSaving(false);
    if (result.error || !result.result) return setError(result.error ?? "The payslips could not be posted.");
    toast.success(`${countLabel(result.result.posted, "payslip")} posted${aside && canSetAside ? `, ${money(gratuity.amountMinor)} of gratuity set aside` : ""}`);
    onDone();
  }

  return (
    <DialogRoot open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Post {countLabel(rows.length, "payslip")} for {periodLabel(period)}</DialogTitle>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }} noValidate>
        <div className="mt-5 space-y-4">
          <div className="flex items-baseline justify-between text-sm"><span>Net pay</span><span className="money text-lg font-semibold">{money(rows.reduce((sum, row) => sum + row.netMinor, 0))}</span></div>
          <FormField label="Payslip date" htmlFor="post-date" required error={closedDateText(date, lockDate)}><Input id="post-date" type="date" className="w-44" value={date} onChange={(event) => setDate(event.target.value)} /></FormField>
          {canSetAside && (
            <div>
              <div className="flex items-center gap-1.5">
                <CheckboxField checked={aside} onCheckedChange={(value) => setAside(value === true)} label={`Set aside gratuity for everybody: ${money(gratuity.amountMinor)}`} />
                <InfoTip label="About setting gratuity aside">Books the end-of-service gratuity your staff earned since the last time as a cost, and as something you owe them. Nothing is paid. See End of service for each person.</InfoTip>
              </div>
              {gratuity.isFirst && <p className="mt-1 ps-6 text-sm text-muted-foreground">Nothing is set aside yet, so this covers all their years until now.{gratuity.heldBefore && ` ${heldBeforeText(gratuity.heldBefore, money)}`}</p>}
            </div>
          )}
          {leftOut.length > 0 && <p className="text-sm text-muted-foreground">Left out, deductions above the pay: {leftOut.slice(0, 5).map((row) => row.name).join(", ")}{leftOut.length > 5 && ` and ${leftOut.length - 5} more`}.</p>}
          {withoutSalary.length > 0 && <p className="text-sm text-muted-foreground">Left out, no salary set: {withoutSalary.slice(0, 5).join(", ")}{withoutSalary.length > 5 && ` and ${withoutSalary.length - 5} more`}.</p>}
          {toCheck.length > 0 && (
            <Callout tone="warning">
              <ul className="space-y-1">{toCheck.slice(0, 5).map((row) => <li key={row.employeeId}><span className="font-medium">{row.name}:</span> {row.note}</li>)}</ul>
              {toCheck.length > 5 && <p className="mt-1">And {toCheck.length - 5} more: choose &quot;To check&quot; in the status filter.</p>}
            </Callout>
          )}
          <FormError message={error} />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button press type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button press type="submit" loading={saving}>Post</Button>
        </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
