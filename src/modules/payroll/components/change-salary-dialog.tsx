"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { MonthInput } from "@/components/ui/month-input";
import { Select } from "@/components/ui/select";
import { formatMoney } from "@/core/format";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { previewSalaryDifferenceAction, saveSalaryAction } from "../actions/payroll-actions";
import { periodLabel } from "../payroll-periods";
import { MAX_TAKE_BACK_SHARE } from "../payroll-rules";
import { calculateUaeEosb } from "../services/eosb-calculator";
import type { SalaryItem } from "../services/pay-lines";
import type { SalaryPreview } from "../services/salary-service";
import { amountOf, amountText, readAmount } from "./money-text";

export type SalaryItemOption = { id: string; name: string; type: "earnings" | "deduction"; kind: string | null };
export type SalaryDialogEmployee = { id: string; name: string; joiningDate: string | null; gratuityEligible: boolean; /** Gratuity to date goes by it as well: the day service counts to, unpaid leave in it, and what was paid before (all of it, once settled). */ gratuity: { until: string; unpaidDays: number; paidMinor: number; isSettled: boolean } };

const percent = (part: number, whole: number) => `${part > 0 ? "+" : ""}${Math.round((part / whole) * 1000) / 10}%`;

export type KnownSalary = { id: string; fromPeriod: string; reason: string | null; payDifference: boolean; takeBack: boolean; items: readonly SalaryItem[] };

/**
 * A salary from a month on. The month says what it is compared with, the
 * salary valid until then, and choosing one that already has a salary opens
 * that one for correction. With `editId` it is that salary, whatever month it
 * is moved to.
 */
export function ChangeSalaryDialog({ businessId, employee, salaries, editId, fromPeriod, items, currency, minorUnit, onClose }: {
  businessId: string;
  employee: SalaryDialogEmployee;
  /** All of theirs, in any order. */
  salaries: readonly KnownSalary[];
  editId?: string;
  /** The month it starts, unless another is chosen. */
  fromPeriod: string;
  items: SalaryItemOption[];
  currency: string;
  minorUnit: number;
  onClose: () => void;
}) {
  const router = useRouter();
  const [from, setFrom] = useState(fromPeriod);
  const at = (period: string) => salaries.find((entry) => (editId ? entry.id === editId : entry.fromPeriod === period));
  const until = (period: string) => salaries.filter((entry) => entry.id !== editId).sort((x, y) => x.fromPeriod.localeCompare(y.fromPeriod)).findLast((entry) => entry.fromPeriod < period)?.items ?? [];
  const salary = at(from);
  const before = until(from);
  const rowsFor = (period: string) => {
    const start = at(period)?.items ?? until(period);
    const ids = start.length ? start.map((item) => item.itemId) : items.filter((item) => ["item-basic-salary", "item-housing-allowance", "item-transport-allowance"].includes(item.id)).map((item) => item.id);
    return ids.map((itemId) => ({ itemId, amount: amountText(start.find((item) => item.itemId === itemId)?.amountMinor, minorUnit) }));
  };
  const [reason, setReason] = useState(salary?.reason ?? "");
  const [rows, setRowsState] = useState(() => rowsFor(fromPeriod));
  const [touched, setTouched] = useState(false);
  const setRows = (change: (current: typeof rows) => typeof rows) => { setTouched(true); setRowsState(change); };
  const chooseMonth = (period: string) => {
    setFrom(period);
    setReason((current) => (touched && current ? current : at(period)?.reason ?? ""));
    setPayDifference(at(period)?.payDifference ?? true);
    setTakeBack(at(period)?.takeBack ?? false);
    // Amounts already typed stay.
    if (!touched) setRowsState(rowsFor(period));
  };
  const [{ difference, paidAbove, overtime }, setPosted] = useState<SalaryPreview>({ difference: null, paidAbove: null, overtime: null });
  const [payDifference, setPayDifference] = useState(salary?.payDifference ?? true);
  const [takeBack, setTakeBack] = useState(salary?.takeBack ?? false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const money = (minor: number) => formatMoney(minor, currency, minorUnit);
  const itemOf = new Map(items.map((item) => [item.id, item]));
  const nowOf = (itemId: string) => before.find((item) => item.itemId === itemId)?.amountMinor ?? 0;
  const net = (list: { type: string | undefined; minor: number }[]) => list.reduce((sum, row) => sum + (row.type === "deduction" ? -row.minor : row.minor), 0);
  const total = net(rows.map((row) => ({ type: itemOf.get(row.itemId)?.type, minor: amountOf(row.amount, minorUnit) })));
  const totalNow = net(before.map((item) => ({ type: item.type, minor: item.amountMinor })));
  const basic = rows.reduce((sum, row) => (itemOf.get(row.itemId)?.kind === "basic" ? sum + amountOf(row.amount, minorUnit) : sum), 0);
  const basicNow = before.reduce((sum, item) => (item.kind === "basic" ? sum + item.amountMinor : sum), 0);
  const { until: servedUntil, unpaidDays, paidMinor, isSettled } = employee.gratuity;
  const gratuity = (minor: number) => (employee.gratuityEligible && !isSettled && employee.joiningDate && employee.joiningDate <= servedUntil
    ? Math.max(0, calculateUaeEosb({ joiningDate: employee.joiningDate, terminationDate: servedUntil, basicSalaryMinor: minor, unpaidLeaveDays: unpaidDays }).gratuityMinor - paidMinor) : 0);
  const [gratuityNow, gratuityNext] = [gratuity(basicNow), gratuity(basic)];

  const amounts = useMemo(() => JSON.stringify(rows.map((row) => ({ itemId: row.itemId, amountMinor: amountOf(row.amount, minorUnit) }))), [minorUnit, rows]);
  useEffect(() => {
    // Asked once typing pauses: what months already posted would fall short by, or paid above it.
    let left = false;
    const timer = setTimeout(() => {
      void previewSalaryDifferenceAction(businessId, { id: salary?.id, employeeId: employee.id, fromPeriod: from, items: JSON.parse(amounts) }).then((result) => { if (!left) setPosted(result); });
    }, 300);
    return () => { left = true; clearTimeout(timer); };
  }, [amounts, businessId, employee.id, from, salary?.id]);


  async function save() {
    setError("");
    let input;
    try {
      input = { id: salary?.id, employeeId: employee.id, fromPeriod: from, reason, payDifference: difference ? payDifference : Boolean(salary?.payDifference), takeBack: paidAbove ? takeBack : Boolean(salary?.takeBack), items: rows.map((row) => ({ itemId: row.itemId, amountMinor: readAmount(row.amount, minorUnit, itemOf.get(row.itemId)?.name ?? "Amount") })) };
    } catch (problem) {
      return setError(actionErrorMessage(problem, "Check the amounts."));
    }
    setSaving(true);
    const result = await saveAnswer(saveSalaryAction(businessId, input));
    setSaving(false);
    if (result.error) return setError(result.error);
    toast.success(`Salary saved from ${periodLabel(from)}`);
    onClose();
    router.refresh();
  }

  const free = items.filter((item) => !rows.some((row) => row.itemId === item.id));
  return (
    <>
    <DialogRoot unsaved={(touched || reason !== (salary?.reason ?? "")) && !saving} open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto" aria-describedby={undefined} onOpenAutoFocus={(event) => { event.preventDefault(); document.querySelector<HTMLInputElement>("[data-first-amount]")?.select(); }}>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }} noValidate>
        <DialogTitle>{salary ? `Correct the salary from ${periodLabel(from)}` : before.length ? "Change salary" : "Set salary"}</DialogTitle>
        <div className="mt-5 space-y-5">
          <FormField label="From" htmlFor="salary-from" required info="The first month it is paid for. A new salary also needs a changed contract at MOHRE."><MonthInput id="salary-from" className="w-44" value={from} onValueChange={chooseMonth} /></FormField>
          <table className="data-table">
            <thead><tr><th>Item</th>{before.length > 0 && <th className="text-right!">Until then</th>}<th className="w-36 text-right!">{before.length ? "New" : `Amount (${currency})`}</th><th className="w-9"><span className="sr-only">Remove</span></th></tr></thead>
            <tbody>
              {rows.map((row, index) => {
                const item = itemOf.get(row.itemId);
                return (
                  <tr key={row.itemId}>
                    <td>{item?.name}{item?.type === "deduction" && <span className="ml-1.5 text-xs text-muted-foreground">deduction</span>}</td>
                    {before.length > 0 && <td className="money text-right text-muted-foreground">{nowOf(row.itemId) ? money(nowOf(row.itemId)) : "—"}</td>}
                    <td><Input aria-label={`${item?.name}, new amount`} inputMode="decimal" className="money ml-auto h-8 w-28 text-right" data-first-amount={index === 0 || undefined} value={row.amount}
                      onChange={(event) => setRows((current) => current.map((entry) => (entry.itemId === row.itemId ? { ...entry, amount: event.target.value } : entry)))} /></td>
                    <td><Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-danger" aria-label={`Remove ${item?.name}`} onClick={() => setRows((current) => current.filter((entry) => entry.itemId !== row.itemId))}><Trash2 className="size-3.5" /></Button></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <td>Total</td>
                {before.length > 0 && <td className="money text-right text-muted-foreground">{money(totalNow)}</td>}
                <td className="money text-right">{money(total)}{totalNow > 0 && total !== totalNow && <span className="block text-xs font-normal text-muted-foreground">{percent(total - totalNow, totalNow)}</span>}</td>
                <td />
              </tr>
            </tfoot>
          </table>
          {free.length > 0 && <Select ariaLabel="Add an item" value="" placeholder="Add an item" className="w-56" onValueChange={(itemId) => setRows((current) => [...current, { itemId, amount: "" }])} options={free.map((item) => ({ value: item.id, label: item.name, ...(item.type === "deduction" ? { badge: "Deduction" } : {}) }))} />}
          <FormField label="Reason" htmlFor="salary-reason"><Input id="salary-reason" maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} /></FormField>
          {before.length > 0 && gratuityNext !== gratuityNow && <p className="text-sm text-muted-foreground">Gratuity owed so far changes from {money(gratuityNow)} to {money(gratuityNext)}.</p>}
          {before.length > 0 && total < totalNow && <Callout tone="warning">Paying less needs the employee&apos;s written consent and a changed contract at MOHRE.</Callout>}
          {paidAbove && <Callout tone="warning">{paidAbove.label} {paidAbove.label.includes(" to ") ? "were" : "was"} posted with {money(paidAbove.amountMinor)} more than this salary.</Callout>}
          {paidAbove && <CheckboxField checked={takeBack} onCheckedChange={(value) => setTakeBack(value === true)} label={`Take it off the next payslips, at most ${MAX_TAKE_BACK_SHARE}% of the pay each month`} />}
          {difference && <CheckboxField checked={payDifference} onCheckedChange={(value) => setPayDifference(value === true)} label={`Pay the difference of ${money(difference.amountMinor)} for ${difference.label} with the next payslip`} />}
          {overtime && <p className="text-sm text-muted-foreground">Overtime already posted for {overtime} is not worked out again.</p>}
          <FormError message={error} />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button press type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button press type="submit" permission="edit" loading={saving}>Save</Button>
        </div>
        </form>
      </DialogContent>
    </DialogRoot>
    </>
  );
}
