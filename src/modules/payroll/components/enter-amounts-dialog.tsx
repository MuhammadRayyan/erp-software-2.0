"use client";

import { useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { countLabel, formatMoney } from "@/core/format";
import { useGuardedClose } from "@/hooks/use-guarded-close";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { saveEntriesAction } from "../actions/payroll-actions";
import { periodLabel } from "../payroll-periods";
import type { MonthItem, MonthRow } from "../services/payroll-month-service";
import { amountOf, amountText, daysOf, pastedAmounts, readAmount } from "./money-text";

/**
 * One item after the other for many people: everyone's overtime down one
 * column, a holiday bonus for all, saved together. Enter and the arrow keys go down the list, and a column
 * copied from a spreadsheet fills it from the box it is pasted in.
 */
export function EnterAmountsDialog({ businessId, period, items, rows, currency, minorUnit, onClose, onDone }: {
  businessId: string;
  period: string;
  items: MonthItem[];
  rows: MonthRow[];
  currency: string;
  minorUnit: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const [itemId, setItemId] = useState(items[0]?.id ?? "");
  /** Item → employee → what is typed, so that going on to the next item keeps the one before. */
  const [typedOf, setTypedOf] = useState<Record<string, Record<string, string>>>({});
  const [everyone, setEveryone] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const item = items.find((entry) => entry.id === itemId);
  const isDays = item?.unit === "days";
  const typed = typedOf[itemId] ?? {};
  const setTyped = (change: (current: Record<string, string>) => Record<string, string>) => setTypedOf((current) => ({ ...current, [itemId]: change(current[itemId] ?? {}) }));
  const savedText = (row: MonthRow, of: MonthItem) => (of.unit === "days" ? (row.unpaidDaysMicros ? String(row.unpaidDaysMicros / 1_000_000) : "") : amountText(row.items[of.id], minorUnit));
  const valueOf = (row: MonthRow) => typed[row.employeeId] ?? savedText(row, item!);
  const changed = rows.flatMap((row) => items.flatMap((of) => {
    const text = typedOf[of.id]?.[row.employeeId];
    return text !== undefined && text.trim() !== savedText(row, of) ? [{ row, item: of, text }] : [];
  }));
  const total = rows.reduce((sum, row) => sum + (isDays ? daysOf(valueOf(row)) / 1_000_000 : amountOf(valueOf(row), minorUnit)), 0);
  const { close, dialog } = useGuardedClose(changed.length > 0 && !saving, onClose);
  const fill = () => { if (everyone.trim()) setTyped(() => Object.fromEntries(rows.map((row) => [row.employeeId, everyone.trim()]))); };

  const focus = (from: HTMLElement, step: number) => {
    const boxes = [...from.closest("table")!.querySelectorAll<HTMLInputElement>("input")];
    const box = boxes[boxes.indexOf(from as HTMLInputElement) + step];
    // Selecting alone does not bring a box further down into view.
    box?.focus();
    box?.select();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" || event.key === "Enter" ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    focus(event.currentTarget, step);
  };
  const onPaste = (event: ClipboardEvent<HTMLInputElement>, index: number) => {
    const values = pastedAmounts(event.clipboardData.getData("text"));
    if (values.length < 2) return;
    event.preventDefault();
    setTyped((current) => ({ ...current, ...Object.fromEntries(values.slice(0, rows.length - index).map((value, offset) => [rows[index + offset].employeeId, value])) }));
  };

  async function save() {
    setError("");
    let input;
    try {
      const byEmployee = new Map<string, { employeeId: string; items: Record<string, { amountMinor: number }>; unpaidDaysMicros?: number }>();
      for (const { row, item: of, text } of changed) {
        const entry = byEmployee.get(row.employeeId) ?? { employeeId: row.employeeId, items: {} };
        if (of.unit === "days") {
          if (text.trim() && !daysOf(text) && Number(text) !== 0) throw new Error(`Check the days of ${row.name}.`);
          entry.unpaidDaysMicros = daysOf(text);
        } else entry.items[of.id] = { amountMinor: readAmount(text, minorUnit, `${of.name}, ${row.name}`) };
        byEmployee.set(row.employeeId, entry);
      }
      input = [...byEmployee.values()];
    } catch (problem) {
      return setError(actionErrorMessage(problem, "Check the amounts."));
    }
    setSaving(true);
    const result = await saveAnswer(saveEntriesAction(businessId, { period, rows: input }));
    setSaving(false);
    if (result.error) return setError(result.error);
    toast.success(`Saved for ${countLabel(input.length, "employee")}`);
    onDone();
  }

  return (
    <>
    <DialogRoot open onOpenChange={(open) => !open && close()}>
      <DialogContent className="flex max-h-[90vh] max-w-lg flex-col" aria-describedby={undefined}>
        <DialogTitle>Enter amounts for {periodLabel(period)}</DialogTitle>
        <div className="mt-5 grid gap-4 sm:grid-cols-[1fr_auto]">
          <FormField label="Item" htmlFor="enter-item">
            <Select id="enter-item" value={itemId} onValueChange={(id) => { setItemId(id); setEveryone(""); }} options={items.map((entry) => ({ value: entry.id, label: entry.name, ...(entry.type === "deduction" ? { badge: "Deduction" } : {}) }))} />
          </FormField>
          <FormField label={isDays ? "Same days for all" : "Same amount for all"} htmlFor="enter-all">
            <div className="flex gap-2">
              <Input id="enter-all" inputMode="decimal" className="money w-28 text-right" value={everyone} onChange={(event) => setEveryone(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); fill(); } }} />
              <Button type="button" variant="secondary" disabled={!everyone.trim()} onClick={fill}>Fill</Button>
            </div>
          </FormField>
        </div>
        <div className="data-panel mt-4 min-h-24 flex-1 [--table-max-height:55vh]">
          <table className="data-table">
            <thead><tr><th>Employee</th><th className="w-36 text-right!">{isDays ? "Days" : `Amount (${currency})`}</th></tr></thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.employeeId}>
                  <td>{row.name}{row.code && <span className="tabular ml-2 text-xs text-muted-foreground">{row.code}</span>}</td>
                  <td><Input aria-label={`${item?.name}, ${row.name}`} inputMode="decimal" className="money ml-auto h-8 w-28 text-right" value={valueOf(row)} onKeyDown={onKeyDown} onPaste={(event) => onPaste(event, index)}
                    onChange={(event) => setTyped((current) => ({ ...current, [row.employeeId]: event.target.value }))} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <FormError message={error} />
        <div className="mt-5 flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">Total <span className="money font-semibold text-foreground">{isDays ? `${total} days` : formatMoney(total, currency, minorUnit)}</span></p>
          <div className="flex gap-2">
            <Button press variant="ghost" onClick={close}>Cancel</Button>
            <Button press loading={saving} disabled={!changed.length} onClick={() => void save()}>Save</Button>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
    {dialog}
    </>
  );
}
