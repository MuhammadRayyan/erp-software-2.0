"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Banknote, CheckCircle2, ChevronLeft, ChevronRight } from "lucide-react";
import { FormError } from "@/components/form-error";
import { SearchInput } from "@/components/list-toolbar";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Link from "@/components/ui/link";
import { InfoTip } from "@/components/ui/info-tip";
import { MonthInput } from "@/components/ui/month-input";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import { requestGuardedNavigation, useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { actionErrorMessage } from "@/lib/action-result";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { savePayRunAction } from "../actions/payroll-actions";
import { deductionNote, unpaidLeaveMinor } from "../payroll-rules";
import { periodLabel, shiftPeriod } from "../payroll-periods";
import type { PayRun, PayRunRow } from "../services/pay-run-service";
import { amountOf, amountText, readAmount } from "./money-text";
import { useRowLimit } from "./use-row-limit";

/** What is typed on a row: extras by item, deductions by advance. */
type Edits = { extras: Record<string, string>; advances: Record<string, string>; days: string; newSalary: boolean };

const daysText = (micros: number) => (micros ? String(micros / 1_000_000) : "");
/** Days as typed ("1.5"), in millionths; 0 while empty or not a number. */
const daysOf = (text: string) => (/^\d{1,2}(\.\d{1,2})?$/.test(text.trim()) ? Math.round(Number(text) * 1_000_000) : 0);

const isOpen = (row: PayRunRow) => !row.payslip || row.payslip.status === "draft";
const startOf = (row: PayRunRow, minorUnit: number): Edits => ({
  extras: Object.fromEntries(Object.entries(row.extras).map(([id, minor]) => [id, amountText(minor, minorUnit)])),
  advances: Object.fromEntries(row.advances.map((advance) => [advance.id, amountText(advance.deductionMinor, minorUnit)])),
  days: daysText(row.unpaidDaysMicros),
  newSalary: false,
});
/** What is typed, the same whatever the order and with emptied fields left out. */
const textOf = ({ extras, advances, days, newSalary }: Edits) =>
  JSON.stringify([[extras, advances].map((values) => Object.entries(values).filter(([, value]) => value.trim()).sort()), days.trim(), newSalary]);
/** Its normal pay: what the draft holds, or the employee's new salary once that is chosen. */
const payOf = (row: PayRunRow, edit: Edits) => (edit.newSalary && row.newSalary ? row.newSalary : row);
const canTick = (row: PayRunRow) => (isOpen(row) ? row.salaryMinor > 0 : (row.payslip?.balanceMinor ?? 0) > 0);

export function PayRunScreen({ businessId, run, currency, minorUnit }: { businessId: string; run: PayRun; currency: string; minorUnit: number }) {
  const router = useRouter();
  const base = `/b/${businessId}/payroll`;
  const money = (minor: number) => formatMoney(minor, currency, minorUnit);
  const [edits, setEdits] = useState<Record<string, Edits>>(() => Object.fromEntries(run.rows.map((row) => [row.employeeId, startOf(row, minorUnit)])));
  // Everyone still to be paid is ticked; someone with no salary set is not.
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(run.rows.filter(canTick).map((row) => row.employeeId)));
  const [date, setDate] = useState(run.date);
  // After a save only the rows that were saved start again: what is typed for the others stays.
  const [shownRun, setShownRun] = useState(run);
  if (shownRun !== run) {
    const seen = new Map(shownRun.rows.map((row) => [row.employeeId, row.seen]));
    const fresh = run.rows.filter((row) => !edits[row.employeeId] || seen.get(row.employeeId) !== row.seen);
    setShownRun(run);
    setEdits((current) => ({ ...current, ...Object.fromEntries(fresh.map((row) => [row.employeeId, startOf(row, minorUnit)])) }));
    setTicked((current) => {
      const next = new Set(current);
      for (const row of fresh) { if (canTick(row)) next.add(row.employeeId); else next.delete(row.employeeId); }
      return next;
    });
    if (run.date !== shownRun.date) setDate(run.date);
  }
  const dirty = useMemo(() => date !== run.date || run.rows.some((row) => isOpen(row) && edits[row.employeeId] && textOf(edits[row.employeeId]) !== textOf(startOf(row, minorUnit))), [date, edits, run, minorUnit]);
  const editOf = (row: PayRunRow) => edits[row.employeeId] ?? startOf(row, minorUnit);
  const [query, setQuery] = useState("");
  const rows = useRowLimit();
  const [saving, setSaving] = useState<"draft" | "post" | null>(null);
  const [refusal, setRefusal] = useState<{ message: string } | null>(null);
  const setError = (message: string) => setRefusal(message ? { message } : null);
  useUnsavedChanges(dirty);

  const hasAdvances = run.rows.some((row) => row.advances.length > 0);
  const daysColumn = run.columns.find((column) => column.unit === "days");
  /** What the days typed take off; untouched ones what the payslip says, which may have been changed there. */
  const unpaidOf = (row: PayRunRow) => {
    const edit = editOf(row);
    const days = daysOf(edit.days);
    if (days && days === row.unpaidDaysMicros && !edit.newSalary && daysColumn) return row.extras[daysColumn.itemId] ?? 0;
    return unpaidLeaveMinor(payOf(row, edit).leave, days / 1_000_000);
  };
  /** The row as it stands with what is typed: net pay, and what to point out about its deductions. */
  const resultOf = (row: PayRunRow) => {
    if (!isOpen(row)) return { net: row.payslip!.netMinor, note: null };
    const edit = editOf(row);
    const typed = (type: "earnings" | "deduction") => run.columns.reduce((sum, column) => (column.type === type && column.unit === "amount" ? sum + amountOf(edit.extras[column.itemId] ?? "", minorUnit) : sum), 0);
    const pay = payOf(row, edit);
    const wageMinor = pay.wageMinor + typed("earnings") - unpaidOf(row);
    const deductionsMinor = pay.fixedDeductionsMinor + typed("deduction") + row.advances.reduce((sum, advance) => sum + amountOf(edit.advances[advance.id] ?? "", minorUnit), 0);
    return { net: wageMinor - deductionsMinor, note: deductionNote({ wageMinor, deductionsMinor }, row.payMethod) };
  };
  const netOf = (row: PayRunRow) => resultOf(row).net;
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase();
    return words ? run.rows.filter((row) => `${row.name} ${row.code ?? ""} ${row.department ?? ""}`.toLowerCase().includes(words)) : run.rows;
  }, [query, run.rows]);
  const chosen = run.rows.filter((row) => ticked.has(row.employeeId));
  const toSave = chosen.filter(isOpen);
  const unpaid = run.rows.filter((row) => (row.payslip?.balanceMinor ?? 0) > 0);
  const toPay = unpaid.filter((row) => ticked.has(row.employeeId));
  const tickable = shown.filter(canTick);
  const allShown = tickable.length > 0 && tickable.every((row) => ticked.has(row.employeeId));

  const type = (employeeId: string, part: "extras" | "advances", id: string, value: string) => {
    setEdits((current) => ({ ...current, [employeeId]: { ...current[employeeId], [part]: { ...current[employeeId][part], [id]: value } } }));
  };
  const takeNewSalary = (employeeId: string) => {
    setEdits((current) => ({ ...current, [employeeId]: { ...current[employeeId], newSalary: true } }));
  };
  const typeDays = (employeeId: string, days: string) => {
    setEdits((current) => ({ ...current, [employeeId]: { ...current[employeeId], days } }));
  };
  const tick = (ids: string[], on: boolean) => setTicked((current) => {
    const next = new Set(current);
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    return next;
  });
  const openMonth = (period: string) => requestGuardedNavigation("#month", () => router.push(`${base}/run?month=${period}`));

  async function save(post: boolean) {
    setError("");
    let input;
    try {
      input = {
        period: run.period, date, post,
        rows: toSave.map((row) => {
          const read = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).map(([id, text]) => [id, readAmount(text, minorUnit, `An amount for ${row.name}`)]));
          const { days, extras, advances, newSalary } = editOf(row);
          if (days.trim() && !daysOf(days) && Number(days) !== 0) throw new Error(`Check the days of unpaid leave of ${row.name}.`);
          // Unpaid leave goes as days; its amount is worked out when it is saved.
          return { employeeId: row.employeeId, seen: row.seen, newSalary, extras: read(Object.fromEntries(Object.entries(extras).filter(([id]) => run.columns.some((column) => column.itemId === id && column.unit === "amount")))), unpaidDaysMicros: daysOf(days), advances: read(advances) };
        }),
      };
    } catch (problem) {
      return setError(actionErrorMessage(problem, "Check the amounts."));
    }
    setSaving(post ? "post" : "draft");
    const result = await savePayRunAction(businessId, input);
    setSaving(null);
    if (result.error || !result.result) return setError(result.error ?? "The payslips could not be saved.");
    toast.success(post ? `${countLabel(result.result.posted, "payslip")} posted` : `${countLabel(result.result.created + result.result.updated, "draft")} saved`);
    router.refresh();
  }

  const cell = "h-8 w-24 text-right";
  return (
    <>
      <PageHeader title="Pay run" description={`Due by ${formatDate(run.dueOn)}`}>
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon" aria-label="Month before" onClick={() => openMonth(shiftPeriod(run.period, -1))}><ChevronLeft className="size-4" /></Button>
          <MonthInput ariaLabel="Month" className="w-44" value={run.period} onValueChange={openMonth} />
          <Button type="button" variant="ghost" size="icon" aria-label="Month after" onClick={() => openMonth(shiftPeriod(run.period, 1))}><ChevronRight className="size-4" /></Button>
        </div>
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <SearchInput value={query} onChange={setQuery} placeholder="Search employees…" ariaLabel="Search employees" />
        <div className="ml-auto flex items-center gap-2">
          <Label htmlFor="run-date">Payslip date</Label>
          <Input id="run-date" type="date" className="w-40" value={date} onChange={(event) => setDate(event.target.value)} />
        </div>
      </div>
      <FormError message={refusal?.message} attempt={refusal} reveal />
      <section aria-label={`Pay run ${periodLabel(run.period)}`} className="data-panel mt-2">
        <div className="overflow-x-auto">
          <table className="data-table min-w-table-lg">
            <thead>
              <tr>
                <th className="w-10"><Checkbox aria-label="Select everyone" checked={allShown} onCheckedChange={(on) => tick(tickable.map((row) => row.employeeId), on === true)} /></th>
                <th>Employee</th>
                <th className="col-numeric text-right!">Salary</th>
                {run.columns.map((column) => <th key={column.itemId} className="col-numeric text-right!">{column.name}{column.unit === "days" ? " (days)" : ""}</th>)}
                {hasAdvances && <th className="col-numeric text-right!">Advances</th>}
                <th className="col-numeric text-right!">Net pay</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, rows.limit).map((row) => {
                const open = isOpen(row);
                const { net, note } = resultOf(row);
                const edit = editOf(row);
                return (
                  <tr key={row.employeeId} data-pay-run-row={row.name}>
                    <td><Checkbox aria-label={`Select ${row.name}`} checked={ticked.has(row.employeeId)} disabled={!open && !row.payslip?.balanceMinor} onCheckedChange={(on) => tick([row.employeeId], on === true)} /></td>
                    <td>
                      <Link href={`${base}/employees/${row.employeeId}`} className="font-medium hover:text-primary hover:underline">{row.name}</Link>
                      <p className="text-xs whitespace-nowrap text-muted-foreground">{[row.code, row.department].filter(Boolean).join(" · ")}</p>
                    </td>
                    <td className="text-right">
                      {row.salaryMinor || !open ? <span className="money">{money(payOf(row, edit).salaryMinor)}</span> : <Link href={`${base}/employees/${row.employeeId}/edit`} className="text-xs text-primary hover:underline">Set salary</Link>}
                      {open && row.newSalary && !edit.newSalary && (
                        <button type="button" className="ml-auto block text-xs whitespace-nowrap text-primary hover:underline" onClick={() => takeNewSalary(row.employeeId)}>Change to {money(row.newSalary.salaryMinor)}</button>
                      )}
                      {row.note && <p className="text-xs text-muted-foreground">{row.note}</p>}
                    </td>
                    {run.columns.map((column) => (
                      <td key={column.itemId} className="text-right">
                        {open && column.unit === "days" ? (
                          <div className="flex flex-col items-end">
                            <Input aria-label={`${column.name}, days, ${row.name}`} inputMode="decimal" className="tabular h-8 w-16 text-right" value={edit.days} onChange={(event) => typeDays(row.employeeId, event.target.value)} />
                            {unpaidOf(row) > 0 && <span className="text-xs whitespace-nowrap text-muted-foreground">-{money(unpaidOf(row))}</span>}
                          </div>
                        ) : open
                          ? <Input aria-label={`${column.name}, ${row.name}`} inputMode="decimal" className={cn("money ml-auto", cell)} value={edit.extras[column.itemId] ?? ""} onChange={(event) => type(row.employeeId, "extras", column.itemId, event.target.value)} />
                          : row.extras[column.itemId] ? <span className="money">{money(row.extras[column.itemId])}</span> : <span className="text-muted-foreground">—</span>}
                      </td>
                    ))}
                    {hasAdvances && (
                      <td className="text-right">
                        {row.advances.length === 0 && <span className="text-muted-foreground">—</span>}
                        {row.advances.map((advance) => (
                          <div key={advance.id} className="flex flex-col items-end py-0.5">
                            {open
                              ? <Input aria-label={`Advance ${advance.advanceNumber}, ${row.name}`} inputMode="decimal" className={cn("money", cell)} value={edit.advances[advance.id] ?? ""} onChange={(event) => type(row.employeeId, "advances", advance.id, event.target.value)} />
                              : <span className="money">{money(advance.deductionMinor)}</span>}
                            <span className="text-xs whitespace-nowrap text-muted-foreground" title={`${advance.advanceNumber}, ${formatDate(advance.date)}`}>of {money(advance.balanceMinor)}</span>
                          </div>
                        ))}
                      </td>
                    )}
                    <td className="text-right">
                      <span className={cn("money font-semibold", net < 0 && "text-danger")}>{money(net)}</span>
                      {note && <span className="ml-1.5 inline-flex align-middle"><InfoTip label={`About the deductions of ${row.name}`} tone="warning">{note}</InfoTip></span>}
                    </td>
                    <td>
                      {row.payslip
                        ? <Link href={`${base}/payslips/${row.payslip.id}`} aria-label={`Payslip ${row.payslip.number}`}><StatusBadge status={row.payslip.status} /></Link>
                        : <span className="text-xs whitespace-nowrap text-muted-foreground">No payslip</span>}
                      {row.ownDate && <p className="text-xs whitespace-nowrap text-muted-foreground">{formatDate(row.ownDate)}</p>}
                      {row.otherPayslips > 0 && <p className="text-xs text-muted-foreground">+{row.otherPayslips} more</p>}
                    </td>
                  </tr>
                );
              })}
              {shown.length === 0 && <tr><td colSpan={6 + run.columns.length} className="py-10 text-center text-sm text-muted-foreground">No employees</td></tr>}
            </tbody>
          </table>
        </div>
        {rows.more(shown.length) && (
          <div className="border-t border-border px-4 py-2 text-center">
            <Button type="button" variant="ghost" size="sm" onClick={rows.showAll}>Show all {shown.length} employees</Button>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
          <p className="text-sm">
            <span className="font-medium">{countLabel(chosen.length, "employee")}</span>
            <span className="text-muted-foreground"> · Net pay </span>
            <span className="money font-semibold">{money(chosen.reduce((sum, row) => sum + netOf(row), 0))}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button press permission="create" variant="secondary" disabled={!toSave.length || Boolean(saving)} loading={saving === "draft"} onClick={() => void save(false)}>Save drafts</Button>
            <Button press permission="post" variant={toPay.length && !toSave.length ? "secondary" : "primary"} disabled={!toSave.length || Boolean(saving)} loading={saving === "post"} onClick={() => void save(true)}>
              <CheckCircle2 className="size-4" /> Post payslips{toSave.length ? ` (${toSave.length})` : ""}
            </Button>
            <Button permission="create" variant={toPay.length && !toSave.length ? "primary" : "secondary"} disabled={!toPay.length} onClick={() => requestGuardedNavigation("#pay", () => router.push(`${base}/payments/new?${toPay.length === unpaid.length ? `month=${run.period}` : `payslips=${toPay.map((row) => row.payslip!.id).join(",")}`}`))}>
              <Banknote className="size-4" /> Pay{toPay.length ? ` (${toPay.length})` : ""}
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
