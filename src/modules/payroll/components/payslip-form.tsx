"use client";

import { NoneYet } from "@/components/none-yet";
import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { DocumentFormFooter, DocumentSaveButton } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { FIELD_WIDTH, FormField } from "@/components/ui/form-field";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import Link from "@/components/ui/link";
import { MonthInput } from "@/components/ui/month-input";
import { RevealField } from "@/components/ui/reveal-field";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { countLabel, formatAmount, formatDate, formatMoney } from "@/core/format";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useUnfinished } from "@/hooks/use-unfinished";
import { useOpenSaved, useWayBack } from "@/hooks/use-way-back";
import { documentNotice } from "@/lib/saved-notice";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { getPayslipDefaultsAction, savePayslipAction } from "../actions/payroll-actions";
import { deductionNote, leaveSalaryMinor, unpaidLeaveMinor, wageOf } from "../payroll-rules";
import { closedDateText, openDate, payslipDate, periodLabel } from "../payroll-periods";
import { hoursText, NO_BASIC, overtimeMinor, overtimeSum } from "../overtime";
import { unusedLeaveText } from "../payroll-text";
import type { getPayslipDefaults } from "../services/payslip-service";
import { focusFirstInvalidField } from "@/lib/form-errors";
import { amountOf, amountText, daysOf, readAmount } from "./money-text";
import { payslipFormLines, type PayslipFormLine } from "./payslip-form-lines";

type Side = "earnings" | "deduction";
type Defaults = ReturnType<typeof getPayslipDefaults>;
export type PayslipFormValues = { /** Of a payslip being edited (`recordVersion`). */ version?: string; employeeId: string; period: string; date: string; payslipNumber: string; notes: string; lines: PayslipFormLine[] };
type Item = { id: string; name: string; type: Side; accountId: string; kind: string | null; rateBasisPoints: number | null };
type Line = PayslipFormLine & { key: number };

/** A line without a payslip item: its account is chosen on the line. */
const OTHER = "other";

let lastKey = 0;
/** Gives each row a key of its own, so removing one never mixes up what is typed in the others. */
const keyed = (rows: PayslipFormLine[]): Line[] => rows.map((row) => ({ ...row, key: ++lastKey }));

export function PayslipForm({ businessId, payslipId, posted = false, initial, initialDefaults, employees, items: activeItems, accounts, currency, minorUnit, today, lockDate, lastDay, closed, openedAt: openedNow }: {
  businessId: string;
  payslipId?: string;
  posted?: boolean;
  initial: PayslipFormValues;
  /** The employee's advances and other payslips of the month, when the page opens with an employee. */
  initialDefaults: Pick<Defaults, "advances" | "existing" | "payMethod" | "leave" | "leaveNote" | "basicMinor" | "leavingDate" | "inactiveItems"> | null;
  employees: { value: string; label: string; description?: string }[];
  items: Item[];
  accounts: { id: string; name: string }[];
  currency: string;
  minorUnit: number;
  today: string;
  /** The books are closed up to this day. */
  lockDate: string | null;
  /** Of a final payslip being edited: the last working day. */
  lastDay?: string | null;
  /** A posted one in a closed period: what that means, before anything is typed. */
  closed?: string | null;
  /** Of a new final payslip: when its lines were worked out. */
  openedAt?: string;
}) {
  const openSaved = useOpenSaved();
  const back = useWayBack();
  const [employeeId, setEmployeeId] = useState(initial.employeeId);
  const [period, setPeriod] = useState(initial.period);
  const [date, setDate] = useState(initial.date);
  const [payslipNumber, setPayslipNumber] = useState(initial.payslipNumber);
  const [notes, setNotes] = useState(initial.notes);
  const [showNumber, setShowNumber] = useState(Boolean(initial.payslipNumber));
  const [showNotes, setShowNotes] = useState(Boolean(initial.notes));
  const [lines, setLines] = useState<Line[]>(() => keyed(initial.lines));
  const [defaults, setDefaults] = useState(initialDefaults);
  const items = useMemo(() => [...activeItems, ...(defaults?.inactiveItems ?? []).filter((item) => !activeItems.some((active) => active.id === item.id))], [activeItems, defaults]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  /** The user changed a line, or the lines are a final settlement: another month keeps them. */
  const [ownLines, setOwnLines] = useState(Boolean(initialDefaults?.leavingDate));
  const [leavingDate, setLeavingDate] = useState(initialDefaults?.leavingDate ?? null);
  // The page may be read again meanwhile; the lines stay the ones it opened with.
  const [openedAt] = useState(openedNow);
  const [refusal, setRefusal] = useState<{ message: string } | null>(null);
  const [noEmployee, setNoEmployee] = useState(false);
  const setError = (message: string) => setRefusal(message ? { message } : null);
  const unfinished = useUnfinished({
    dirty,
    values: { employeeId, period, date, payslipNumber, notes, lines: lines.map((line) => ({ ...line, key: 0 })), ownLines, leavingDate },
    restore: (typed) => {
      setEmployeeId(typed.employeeId);
      setPeriod(typed.period);
      setDate(typed.date);
      setPayslipNumber(typed.payslipNumber);
      setNotes(typed.notes);
      setShowNumber(Boolean(typed.payslipNumber));
      setShowNotes(Boolean(typed.notes));
      setLines(keyed(typed.lines));
      setOwnLines(typed.ownLines);
      setLeavingDate(typed.leavingDate);
      setDirty(true);
      // The advances and leave of whoever was chosen; the lines stay as typed.
      if (typed.employeeId && (typed.employeeId !== employeeId || typed.period !== period)) {
        void saveAnswer(getPayslipDefaultsAction(businessId, typed.employeeId, typed.period, payslipId)).then((result) => (result.defaults ? setDefaults(result.defaults) : setError(result.error ?? "")));
      }
    },
  });
  const money = (minor: number) => formatMoney(minor, currency, minorUnit);
  const base = `/b/${businessId}/payroll/payslips`;

  /** Another employee, or another month while nothing was typed: a new payslip starts again from the salary. An existing one keeps its lines. */
  async function choose(nextEmployee: string, nextPeriod: string) {
    const keep = Boolean(payslipId) || (ownLines && nextEmployee === employeeId);
    setDirty(true);
    setError("");
    setEmployeeId(nextEmployee);
    if (!keep) { setOwnLines(false); setLeavingDate(null); }
    if (nextPeriod !== period) {
      setPeriod(nextPeriod);
      if (!date || date === openDate(payslipDate(period, today), today, lockDate)) setDate(openDate(payslipDate(nextPeriod, today), today, lockDate));
    }
    if (!nextEmployee) return;
    setLoading(true);
    const result = await saveAnswer(getPayslipDefaultsAction(businessId, nextEmployee, nextPeriod, payslipId));
    setLoading(false);
    if (result.error || !result.defaults) return setError(result.error ?? "The employee's salary could not be read.");
    setDefaults(result.defaults);
    if (!keep) setLines(keyed(payslipFormLines(result.defaults.lines, minorUnit)));
  }

  const touch = () => { setDirty(true); setOwnLines(true); };
  const change = (key: number, patch: Partial<PayslipFormLine>) => {
    touch();
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };
  const add = (rows: PayslipFormLine[]) => { touch(); setLines((current) => [...current, ...keyed(rows)]); };
  const remove = (key: number) => { touch(); setLines((current) => current.filter((line) => line.key !== key)); };

  const sum = (type: Side) => lines.reduce((total, line) => (line.type === type ? total + amountOf(line.amount, minorUnit) : total), 0);
  const gross = sum("earnings");
  const deductions = sum("deduction");
  const net = gross - deductions;
  const kindOf = (itemId: string) => items.find((item) => item.id === itemId)?.kind ?? null;
  /** Unpaid leave and unused leave paid out have days, overtime has hours: they count, not only the amount. */
  const unitOf = (itemId: string) => (["unpaid_leave", "leave_salary"].includes(kindOf(itemId) ?? "") ? "days" as const : rateOf(itemId) ? "hours" as const : null);
  const rateOf = (itemId: string) => items.find((item) => item.id === itemId)?.rateBasisPoints ?? null;
  const note = deductionNote(wageOf(lines.map((line) => ({ type: line.type, itemKind: kindOf(line.itemId), amountMinor: amountOf(line.amount, minorUnit), correctsPeriod: line.correctsPeriod })), period), defaults?.payMethod);
  /** Days of leave and hours of overtime fill in the amount and the wording; both can still be changed. */
  const typeDays = (line: Line, days: string) => {
    const count = Number(days);
    const rate = rateOf(line.itemId);
    if (rate) {
      const micros = daysOf(days), item = items.find((entry) => entry.id === line.itemId)!;
      return change(line.key, { days, ...(defaults ? { amount: amountText(overtimeMinor(defaults.basicMinor, micros, rate), minorUnit), description: micros ? `${item.name}, ${hoursText(micros)}` : item.name } : {}) });
    }
    const known = /^\d{1,3}(\.\d{1,2})?$/.test(days.trim()) && defaults;
    const name = items.find((item) => item.id === line.itemId)?.name ?? "";
    change(line.key, { days, ...(known ? { amount: amountText(kindOf(line.itemId) === "leave_salary" ? leaveSalaryMinor(defaults.basicMinor, count) : unpaidLeaveMinor(defaults.leave, count), minorUnit), description: kindOf(line.itemId) === "leave_salary" ? unusedLeaveText(count) : count ? `${name} (${countLabel(count, "day")})` : name } : {}) });
  };
  const advances = defaults?.advances ?? [];
  const advanceOf = (id: string | null) => advances.find((advance) => advance.id === id);
  const spare = advances.filter((advance) => !lines.some((line) => line.advanceId === advance.id));
  const advanceItem = items.find((item) => item.kind === "advance");

  async function save() {
    // Stays on after a save, until the next page is there.
    if (saving) return;
    setError("");
    if (!employeeId) {
      setNoEmployee(true);
      return focusFirstInvalidField(null);
    }
    let input;
    try {
      input = {
        id: payslipId, version: initial.version, employeeId, period, date, payslipNumber: showNumber ? payslipNumber : "", notes: showNotes ? notes : "", leavingDate, openedAt,
        lines: lines.filter((line) => line.amount.trim() || line.itemId || line.description.trim()).map((line) => ({
          itemId: line.itemId || null, type: line.type, accountId: line.accountId, advanceId: line.advanceId, correctsPeriod: line.correctsPeriod,
          description: line.description.trim() || items.find((item) => item.id === line.itemId)?.name || "",
          amountMinor: readAmount(line.amount, minorUnit, line.description || "Amount"),
          quantityMicros: (line.correctsPeriod || unitOf(line.itemId)) && Number(line.days) > 0 ? Math.round(Number(line.days) * 1_000_000) : null,
        })),
      };
    } catch (problem) {
      return setError(actionErrorMessage(problem, "Check the amounts."));
    }
    setSaving(true);
    const result = await saveAnswer(savePayslipAction(businessId, input));
    if (result.error) {
      setSaving(false);
      return setError(result.error);
    }
    unfinished.forget();
    setDirty(false);
    openSaved({ path: `${base}/${result.id}`, notice: documentNotice("Payslip", payslipId && (posted ? "posted" : "draft"), posted ? "posted" : "draft"), created: !payslipId });
  }

  const table = (type: Side) => {
    const rows = lines.filter((line) => line.type === type);
    const title = type === "earnings" ? "Earnings" : "Deductions";
    const choices = items.filter((item) => item.type === type && item.kind !== "advance");
    return (
      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">{title}</h2>
        <div className="relative mt-4 overflow-x-auto">
        <table className="line-item-table w-full min-w-xl">
          <thead>
            <tr>
              <th className="w-[38%]">Item</th>
              <th>Description</th>
              <th className="col-numeric w-36 text-right!">Amount ({currency})</th>
              <th className="w-10"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((line) => {
              const advance = advanceOf(line.advanceId);
              return (
                <tr key={line.key}>
                  <td className="align-top">
                    {line.advanceId ? (
                      <div className="px-1 py-1.5 text-sm">
                        {advanceItem?.name ?? "Advance"}
                        {advance && (
                          <p className="text-xs text-muted-foreground">
                            {formatDate(advance.date)}, {money(advance.amountMinor)}. {money(Math.max(0, advance.balanceMinor - amountOf(line.amount, minorUnit)))} left after this.
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <Select
                          ariaLabel={`${title} item`}
                          size="sm"
                          value={line.itemId || OTHER}
                          onValueChange={(itemId) => {
                            const item = items.find((entry) => entry.id === itemId);
                            const previous = items.find((entry) => entry.id === line.itemId);
                            change(line.key, item
                              // Wording of one's own stays; the item's name follows the item.
                              ? { itemId, accountId: item.accountId, description: !line.description.trim() || line.description === previous?.name ? item.name : line.description }
                              : { itemId: "" });
                          }}
                          options={[...choices.map((item) => ({ value: item.id, label: item.name })), { value: OTHER, label: "Other" }]}
                        />
                        {unitOf(line.itemId) === "hours" && !defaults?.basicMinor ? defaults && <p className="text-xs text-muted-foreground">{NO_BASIC}</p> : unitOf(line.itemId) && !line.correctsPeriod && (
                          <label className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                            <Input aria-label={unitOf(line.itemId) === "hours" ? `Hours, ${items.find((item) => item.id === line.itemId)?.name}` : kindOf(line.itemId) === "leave_salary" ? "Days of unused leave" : "Days of unpaid leave"} inputMode="decimal" className="tabular h-8 w-16 text-right" value={line.days} onChange={(event) => typeDays(line, event.target.value)} /> {unitOf(line.itemId)}
                            {unitOf(line.itemId) === "hours" && daysOf(line.days) > 0 && <span className="tabular">{overtimeSum(defaults!.basicMinor, daysOf(line.days), rateOf(line.itemId)!, amountOf(line.amount, minorUnit), (minor) => formatAmount(minor, currency, minorUnit))}</span>}
                          </label>
                        )}
                        {!line.itemId && (
                          <Select ariaLabel="Account" size="sm" searchable placeholder="Account" value={line.accountId} onValueChange={(accountId) => change(line.key, { accountId })} options={accounts.map((account) => ({ value: account.id, label: account.name }))} />
                        )}
                      </div>
                    )}
                  </td>
                  <td className="align-top"><Input aria-label="Description" className="h-8" value={line.description} onChange={(event) => change(line.key, { description: event.target.value })} /></td>
                  <td className="align-top"><Input aria-label={`Amount, ${line.description || title}`} inputMode="decimal" className="money h-8 text-right" value={line.amount} onChange={(event) => change(line.key, { amount: event.target.value })} /></td>
                  <td className="text-center align-top">
                    <Button type="button" variant="ghost" size="sm" className="mt-0.5 size-7 p-0 text-muted-foreground hover:bg-danger/10 hover:text-danger" aria-label={`Remove ${line.description || "line"}`} onClick={() => remove(line.key)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button press type="button" variant="secondary" size="sm" onClick={() => {
            const item = choices.find((entry) => !rows.some((row) => row.itemId === entry.id));
            add([{ itemId: item?.id ?? "", type, description: item?.name ?? "", accountId: item?.accountId ?? "", amount: "", days: "", advanceId: null }]);
          }}>
            <Plus className="size-3.5" /> Add {type === "earnings" ? "earning" : "deduction"}
          </Button>
          {type === "deduction" && spare.map((advance) => (
            <Button key={advance.id} press type="button" variant="secondary" size="sm" onClick={() => add([{
              itemId: advanceItem?.id ?? "", type, description: `Advance ${advance.advanceNumber}`, accountId: advance.accountId,
              amount: amountText(Math.min(advance.proposedMinor || advance.balanceMinor, Math.max(0, net)), minorUnit), days: "", advanceId: advance.id,
            }])}>
              <Plus className="size-3.5" /> Advance {advance.advanceNumber} ({money(advance.balanceMinor)} left)
            </Button>
          ))}
        </div>
      </section>
    );
  };

  return (
    <div className="max-w-4xl space-y-7">
      <UnfinishedBanner unfinished={unfinished} />
      <FormError message={refusal?.message} attempt={refusal} />
      {closed && <Callout tone="warning">{closed}</Callout>}
      <section className="border-b border-border pb-7">
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr]">
          <FormField label="Employee" htmlFor="employeeId" required error={noEmployee && !employeeId ? "Choose an employee" : undefined} className="sm:col-span-2 lg:col-span-1">
            <Select id="employeeId" ariaInvalid={noEmployee && !employeeId} searchable value={employeeId} disabled={posted} onValueChange={(value) => void choose(value, period)} options={employees} noneYet={<NoneYet kind="employee" />} placeholder="Choose an employee" />
          </FormField>
          <FormField label="Month" htmlFor="period" required>
            <MonthInput id="period" value={period} onValueChange={(value) => void choose(employeeId, value)} />
          </FormField>
          <FormField label="Date" htmlFor="date" required error={closed ? undefined : closedDateText(date, lockDate)}>
            <Input id="date" type="date" value={date} onChange={(event) => { setDirty(true); setDate(event.target.value); }} />
          </FormField>
        </div>
        {(leavingDate ?? lastDay) && (
          <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="text-muted-foreground">Last working day</span> <span className="font-medium">{formatDate(leavingDate ?? lastDay)}</span>
            {payslipId ? <InfoTip label="About the last working day">To change it, {posted ? "void this payslip" : "delete this draft"} and make it again under End of service.</InfoTip>
              : <Link href={back?.href ?? `/b/${businessId}/payroll/end-of-service/${employeeId}?lastDay=${leavingDate}`} className="text-primary hover:underline">Change</Link>}
          </div>
        )}
        {defaults && defaults.existing.length > 0 && (
          <Callout tone="warning" className="mt-5">
            This employee already has a payslip for {periodLabel(period)}:{" "}
            {defaults.existing.map((payslip, index) => <span key={payslip.id}>{index > 0 && ", "}<Link href={`${base}/${payslip.id}`} className="font-medium underline">{payslip.number}</Link></span>)}.
          </Callout>
        )}
      </section>

      <div className={loading ? "pointer-events-none space-y-7 opacity-60" : "space-y-7"} aria-busy={loading}>
        {table("earnings")}
        {table("deduction")}
      </div>

      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-64 flex-1 space-y-4">
          <RevealField label="Payslip number" checked={showNumber} onCheckedChange={setShowNumber} contentClassName={FIELD_WIDTH.sm}>
            <Input aria-label="Payslip number" className="tabular" value={payslipNumber} onChange={(event) => { setDirty(true); setPayslipNumber(event.target.value); }} />
          </RevealField>
          <RevealField label="Notes" checked={showNotes} onCheckedChange={setShowNotes} contentClassName={FIELD_WIDTH.lg}>
            <Textarea aria-label="Notes" rows={3} value={notes} onChange={(event) => { setDirty(true); setNotes(event.target.value); }} />
          </RevealField>
        </div>
        <dl className="min-w-64 space-y-1.5 text-sm" aria-label="Totals">
          <div className="flex justify-between gap-8"><dt>Gross earnings</dt><dd className="money">{money(gross)}</dd></div>
          <div className="flex justify-between gap-8 text-muted-foreground"><dt>Deductions</dt><dd className="money">{deductions ? `-${money(deductions)}` : money(0)}</dd></div>
          <div className="flex justify-between gap-8 border-t border-border pt-2 text-base font-semibold"><dt>Net pay</dt><dd className={net < 0 ? "money text-danger" : "money"}>{money(net)}</dd></div>
        </dl>
      </div>
      {note && net >= 0 && <Callout tone="warning">{note}</Callout>}
      {defaults?.leaveNote && <Callout tone="warning">{defaults.leaveNote}</Callout>}

      <DocumentFormFooter cancelHref={payslipId ? `${base}/${payslipId}` : base} status={posted ? "posted" : "draft"}>
        <DocumentSaveButton issued={posted} issuedPermission="post" isSubmitting={saving} onSaveDraft={() => void save()} onSaveChanges={() => void save()} />
      </DocumentFormFooter>
    </div>
  );
}
