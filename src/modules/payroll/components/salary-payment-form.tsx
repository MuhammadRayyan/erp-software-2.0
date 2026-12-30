"use client";

import { useMemo, useState } from "react";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { AskApprover } from "@/components/documents/ask-approver";
import { MoneyKindSwitch, type MoneyKindChoice } from "@/components/documents/money-kind-switch";
import { FormError } from "@/components/form-error";
import { SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { FIELD_WIDTH, FormField } from "@/components/ui/form-field";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { RevealField } from "@/components/ui/reveal-field";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { countLabel, formatMoney } from "@/core/format";
import { useSearchParams } from "next/navigation";
import { DetourLink } from "@/components/detour-link";
import { SEE, withParams } from "@/lib/way-back";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useUnfinished } from "@/hooks/use-unfinished";
import { useOpenSaved, useWayBack } from "@/hooks/use-way-back";
import { documentNotice } from "@/lib/saved-notice";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { CashShort } from "@/modules/banking/cash-short";
import { saveSalaryPaymentAction } from "../actions/payroll-actions";
import { PAY_METHOD_LABELS, PAY_METHODS, type PayMethod } from "../payroll-input";
import { closedDateText, periodLabel } from "../payroll-periods";
import { amountOf, amountText, readAmount } from "./money-text";
import { useRowLimit } from "./use-row-limit";

export type PayableRow = {
  payslipId: string; payslipNumber: string; period: string; employeeName: string; employeeCode: string | null; department: string | null; payMethod: PayMethod;
  /** The most that can be paid on it now. */
  payableMinor: number;
  /** What this payment pays; the whole of it on a new one. */
  amountMinor: number;
  ticked: boolean;
};

export function SalaryPaymentForm({ businessId, paymentId, status = "draft", initial, rows, bankAccounts, cash, usualAccounts, lockDate, closed, currency, minorUnit, approvalLimit, other }: {
  businessId: string;
  paymentId?: string;
  status?: "draft" | "posted";
  initial: { /** Of a payment being edited (`recordVersion`). */ version?: string; date: string; bankAccountId: string; reference: string; notes: string };
  rows: PayableRow[];
  bankAccounts: { value: string; label: string }[];
  /** What is in each cash box (`cashInHand`). */
  cash: Record<string, number>;
  /** Of a new one: what each way of paying starts with. */
  usualAccounts?: Record<PayMethod, string>;
  /** The books are closed up to this day. */
  lockDate: string | null;
  /** A posted one in a closed period: what that means, before anything is typed. */
  closed: string | null;
  currency: string;
  minorUnit: number;
  /** From this total on the person can only save a draft (`approvalLimit` of the approval policy); null: never. */
  approvalLimit: number | null;
  /** Set when it stands on the page of a new payment, as what is paid to employees. */
  other?: { choice?: MoneyKindChoice; cancelHref: string; /** The bank statement line it is recorded from. */ statementLineId?: string };
}) {
  const openSaved = useOpenSaved();
  const back = useWayBack();
  const search = useSearchParams();
  const [values, setValues] = useState(initial);
  const [ticked, setTicked] = useState(() => new Set(rows.filter((row) => row.ticked).map((row) => row.payslipId)));
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((row) => [row.payslipId, amountText(row.amountMinor, minorUnit)])));
  const [separately, setSeparately] = useState(false);
  const [showReference, setShowReference] = useState(Boolean(initial.reference));
  const [showNotes, setShowNotes] = useState(Boolean(initial.notes));
  const [query, setQuery] = useState("");
  const [period, setPeriod] = useState("");
  const [method, setMethod] = useState("");
  const limited = useRowLimit();
  const [saving, setSaving] = useState<"draft" | "post" | null>(null);
  const [refusal, setRefusal] = useState<{ message: string } | null>(null);
  const setError = (message: string) => setRefusal(message ? { message } : null);
  const [dirty, setDirty] = useState(false);
  const unfinished = useUnfinished({
    dirty,
    values: { ...values, ticked: [...ticked], amounts, separately },
    restore: ({ ticked, amounts, separately, ...values }) => {
      setValues(values);
      setTicked(new Set(ticked));
      setAmounts(amounts);
      setSeparately(separately);
      setShowReference(Boolean(values.reference));
      setShowNotes(Boolean(values.notes));
      setDirty(true);
    },
  });
  const money = (minor: number) => formatMoney(minor, currency, minorUnit);
  const base = `/b/${businessId}/payroll/payments`;
  const posted = status === "posted";
  const set = (patch: Partial<typeof values>) => { setDirty(true); setValues((current) => ({ ...current, ...patch })); };

  const periods = useMemo(() => [...new Set(rows.map((row) => row.period))].sort().reverse(), [rows]);
  const methods = useMemo(() => PAY_METHODS.filter((value) => rows.some((row) => row.payMethod === value)), [rows]);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase();
    return rows.filter((row) => (!period || row.period === period) && (!method || row.payMethod === method)
      && (!words || `${row.employeeName} ${row.employeeCode ?? ""} ${row.department ?? ""} ${row.payslipNumber}`.toLowerCase().includes(words)));
  }, [rows, query, period, method]);
  const chosen = rows.filter((row) => ticked.has(row.payslipId));
  const total = chosen.reduce((sum, row) => sum + amountOf(amounts[row.payslipId], minorUnit), 0);
  const needsApproval = !posted && reachesApprovalLimit(approvalLimit, total);
  /** The one chosen, else the usual one of whoever is ticked first. */
  const bankAccountId = values.bankAccountId || usualAccounts?.[chosen[0]?.payMethod ?? "wps"] || "";
  const mixed = new Set(chosen.map((row) => row.payMethod)).size > 1;

  const tick = (ids: string[], on: boolean) => {
    setDirty(true);
    setTicked((current) => {
      const next = new Set(current);
      for (const id of ids) { if (on) next.add(id); else next.delete(id); }
      return next;
    });
  };

  async function save(intent: "draft" | "post") {
    // Stays on after a save, until the next page is there.
    if (saving) return;
    setError("");
    if (!bankAccountId) return setError("Choose the account it is paid from.");
    if (!chosen.length) return setError("Tick at least one employee.");
    let lines;
    try {
      lines = chosen.map((row) => ({ payslipId: row.payslipId, amountMinor: readAmount(amounts[row.payslipId], minorUnit, `The amount for ${row.employeeName}`) }));
    } catch (problem) {
      return setError(actionErrorMessage(problem, "Check the amounts."));
    }
    setSaving(intent);
    const result = await saveAnswer(saveSalaryPaymentAction(businessId, { id: paymentId, version: values.version, date: values.date, bankAccountId, reference: showReference ? values.reference : "", notes: showNotes ? values.notes : "", lines, separately: !paymentId && separately, statementLineId: other?.statementLineId }, intent));
    if (result.error || !result.ids) {
      setSaving(null);
      return setError(result.error ?? "The salary payment could not be saved.");
    }
    unfinished.forget();
    setDirty(false);
    const several = result.ids.length > 1;
    openSaved({
      path: several ? base : `${base}/${result.ids[0]}`,
      // Payments, where it was opened, doesn't list what employees get: it says where it went.
      notice: other && intent === "post" ? ["Saved under Salary payments", result.openedLines].filter(Boolean).join(". ")
        : several && intent === "post" ? `${result.ids.length} salary payments posted` : [documentNotice("Salary payment", paymentId && status, intent === "post" ? "posted" : "draft"), result.openedLines].filter(Boolean).join(". "),
      params: other && intent === "post" && !several ? { [SEE]: "/payroll/payments" } : undefined,
      created: !paymentId,
    });
  }

  return (
    <div className="space-y-7">
      <UnfinishedBanner unfinished={unfinished} />
      {other?.choice && <MoneyKindSwitch onSwitch={unfinished.forget} choice={other.choice} typed={() => ({ date: values.date, bankAccountId, reference: values.reference })} />}
      <FormError message={refusal?.message} attempt={refusal} />
      {closed && <Callout tone="warning">{closed}</Callout>}
      <section className="border-b border-border pb-7">
        <div className="grid max-w-3xl gap-5 sm:grid-cols-2">
          <FormField label="Paid from" htmlFor="bankAccountId" required>
            <Select id="bankAccountId" value={bankAccountId} onValueChange={(bankAccountId) => set({ bankAccountId })} options={bankAccounts} placeholder="Choose an account" />
            <CashShort cash={cash} accountId={bankAccountId} name={bankAccounts.find((account) => account.value === bankAccountId)?.label} amountMinor={total} ownMinor={posted && bankAccountId === initial.bankAccountId ? rows.reduce((sum, row) => sum + (row.ticked ? row.amountMinor : 0), 0) : 0} currency={currency} />
          </FormField>
          <FormField label="Date" htmlFor="date" required error={closed ? undefined : closedDateText(values.date, lockDate)}>
            <Input id="date" type="date" className={FIELD_WIDTH.sm} value={values.date} onChange={(event) => set({ date: event.target.value })} />
          </FormField>
        </div>
      </section>

      <section aria-label="Employees">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-base font-semibold">Employees</h2>
          <SearchInput value={query} onChange={setQuery} placeholder="Search employees…" ariaLabel="Search employees" />
          {periods.length > 1 && <ToolbarSelect value={period} onChange={setPeriod} ariaLabel="Filter by month" options={[{ value: "", label: "All months" }, ...periods.map((value) => ({ value, label: periodLabel(value) }))]} />}
          {methods.length > 1 && <ToolbarSelect value={method} onChange={setMethod} ariaLabel="Filter by how they are paid" options={[{ value: "", label: "WPS, bank and cash" }, ...methods.map((value) => ({ value, label: PAY_METHOD_LABELS[value] }))]} />}
          {other && <Button press permission="create" permissionModule="payroll" asChild variant="ghost" size="sm" className="ml-auto"><DetourLink back={back ? "pass" : "cancel"} href={withParams(`/b/${businessId}/payroll/advances/new`, { date: values.date, bankAccountId: bankAccountId || undefined, reference: values.reference || undefined, amount: search.get("amount") ?? undefined, statementLineId: other.statementLineId })}>Give advance</DetourLink></Button>}
        </div>
        <div className="data-panel">
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-md">
              <thead>
                <tr>
                  <th className="w-10"><Checkbox aria-label="Select everyone shown" checked={shown.length > 0 && shown.every((row) => ticked.has(row.payslipId))} onCheckedChange={(on) => tick(shown.map((row) => row.payslipId), on === true)} /></th>
                  <th>Employee</th><th>Month</th><th>Payslip</th><th>Paid by</th><th className="text-right!">To pay</th><th className="w-40 text-right!">Amount</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, limited.limit).map((row) => (
                  <tr key={row.payslipId}>
                    <td><Checkbox aria-label={`Pay ${row.employeeName}, ${periodLabel(row.period)}`} checked={ticked.has(row.payslipId)} onCheckedChange={(on) => tick([row.payslipId], on === true)} /></td>
                    <td><span className="font-medium">{row.employeeName}</span>{row.employeeCode && <span className="tabular ml-2 text-xs text-muted-foreground">{row.employeeCode}</span>}</td>
                    <td>{periodLabel(row.period)}</td>
                    <td className="tabular text-muted-foreground">{row.payslipNumber}</td>
                    <td className="text-muted-foreground">{PAY_METHOD_LABELS[row.payMethod]}</td>
                    <td className="money text-right">{money(row.payableMinor)}</td>
                    <td className="text-right">
                      <Input aria-label={`Amount for ${row.employeeName}, ${periodLabel(row.period)}`} inputMode="decimal" className="money ml-auto h-8 w-32 text-right" value={amounts[row.payslipId]}
                        onChange={(event) => { setAmounts((current) => ({ ...current, [row.payslipId]: event.target.value })); if (!ticked.has(row.payslipId)) tick([row.payslipId], true); setDirty(true); }} />
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={7} className="py-10 text-center text-sm text-muted-foreground">{rows.length ? "No one matches" : "Every posted payslip is paid"}</td></tr>}
              </tbody>
            </table>
          </div>
          {limited.more(shown.length) && <div className="border-t border-border px-4 py-2 text-center"><Button type="button" variant="ghost" size="sm" onClick={limited.showAll}>Show all {shown.length}</Button></div>}
          <div className="flex items-center justify-between border-t border-border px-4 py-3 text-sm">
            <span className="font-medium">{countLabel(chosen.length, "payslip")}</span>
            <span><span className="text-muted-foreground">Total </span><span className="money text-base font-semibold">{money(total)}</span></span>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        {!paymentId && chosen.length > 1 && (
          <div className="flex items-center gap-1.5">
            <CheckboxField checked={separately} onCheckedChange={(on) => { setDirty(true); setSeparately(on === true); }} label="A separate payment for each employee" />
            <InfoTip label="About separate payments">Tick it when your bank statement shows one line per employee. A WPS file or a bulk transfer is one line: leave it unticked.</InfoTip>
          </div>
        )}
        {mixed && !separately && <p className="text-sm text-muted-foreground">These employees are paid in different ways. Pay each group on its own to match your bank and cash.</p>}
        <RevealField label="Reference" checked={showReference} onCheckedChange={setShowReference} contentClassName={FIELD_WIDTH.md}>
          <Input aria-label="Reference" value={values.reference} onChange={(event) => set({ reference: event.target.value })} />
        </RevealField>
        <RevealField label="Notes" checked={showNotes} onCheckedChange={setShowNotes} contentClassName={FIELD_WIDTH.lg}>
          <Textarea aria-label="Notes" rows={3} value={values.notes} onChange={(event) => set({ notes: event.target.value })} />
        </RevealField>
      </section>

      <DocumentFormFooter cancelHref={other ? other.cancelHref : paymentId ? `${base}/${paymentId}` : base} status={status}>
        {needsApproval && <AskApprover />}
        {!posted && <Button press permission="save" permissionModule="payroll" type="button" variant={needsApproval ? "primary" : "secondary"} loading={saving === "draft"} disabled={Boolean(saving)} onClick={() => void save("draft")}>Save draft</Button>}
        {!needsApproval && <Button press permission={["save", "post"]} permissionModule="payroll" type="button" loading={saving === "post"} disabled={Boolean(saving)} onClick={() => void save("post")}>{posted ? "Save changes" : "Post payment"}</Button>}
      </DocumentFormFooter>
    </div>
  );
}
