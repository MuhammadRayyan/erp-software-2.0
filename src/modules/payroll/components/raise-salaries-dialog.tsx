"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FormError } from "@/components/form-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { MonthInput } from "@/components/ui/month-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { countLabel, formatMoney } from "@/core/format";
import { useGuardedClose } from "@/hooks/use-guarded-close";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { getRaiseBasisAction, raiseSalariesAction } from "../actions/payroll-actions";
import { periodLabel } from "../payroll-periods";
import type { RaiseBasis } from "../services/salary-service";
import { amountOf, amountText, readAmount } from "./money-text";

/**
 * The yearly raise: a percentage or an amount on the basic salary of everyone
 * chosen, as it is in the month it starts, and still to be changed for each.
 * Someone who already has a salary coming is left out until ticked.
 */
export function RaiseSalariesDialog({ businessId, employeeIds, currency, minorUnit, nextPeriod, thisPeriod, onClose, onDone }: {
  businessId: string;
  employeeIds: string[];
  currency: string;
  minorUnit: number;
  /** The first month nobody has a posted payslip for. */
  nextPeriod: string;
  thisPeriod: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const router = useRouter();
  const [from, setFrom] = useState(nextPeriod);
  const [people, setPeople] = useState<RaiseBasis[] | null>(null);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [by, setBy] = useState<"percent" | "amount">("percent");
  const [value, setValue] = useState("");
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [payDifference, setPayDifference] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const money = (minor: number) => formatMoney(minor, currency, minorUnit);

  useEffect(() => {
    let left = false;
    void getRaiseBasisAction(businessId, employeeIds, from).then((result) => {
      if (left) return;
      if (result.error || !result.rows) return setError(result.error ?? "The salaries could not be read.");
      setPeople(result.rows);
      setTyped({});
    });
    return () => { left = true; };
  }, [businessId, employeeIds, from]);

  const paid = (people ?? []).filter((person) => person.basicMinor > 0);
  const isTicked = (person: RaiseBasis) => ticked[person.employeeId] ?? !person.comingPeriod;
  const raised = (person: RaiseBasis) => {
    if (by === "amount") return person.basicMinor + amountOf(value, minorUnit);
    const share = /^\d{1,3}(\.\d{1,2})?$/.test(value.trim()) ? Number(value) : 0;
    return Math.round((person.basicMinor * (100 + share)) / 100);
  };
  const textOf = (person: RaiseBasis) => typed[person.employeeId] ?? amountText(raised(person), minorUnit);
  const changed = paid.filter((person) => isTicked(person) && amountOf(textOf(person), minorUnit) !== person.basicMinor);
  const more = changed.reduce((sum, person) => sum + amountOf(textOf(person), minorUnit) - person.basicMinor, 0);
  const { close, dialog } = useGuardedClose((value.trim() !== "" || Object.keys(typed).length > 0) && !saving, onClose);

  async function save() {
    setError("");
    let rows;
    try {
      rows = changed.map((person) => ({ employeeId: person.employeeId, basicMinor: readAmount(textOf(person), minorUnit, `The basic salary of ${person.name}`) }));
    } catch (problem) {
      return setError(actionErrorMessage(problem, "Check the amounts."));
    }
    setSaving(true);
    const result = await saveAnswer(raiseSalariesAction(businessId, { fromPeriod: from, reason, payDifference, rows }));
    setSaving(false);
    if (result.error) return setError(result.error);
    toast.success(`Salary changed for ${countLabel(rows.length, "employee")} from ${periodLabel(from)}`);
    onDone();
    router.refresh();
  }

  return (
    <>
    <DialogRoot open onOpenChange={(open) => !open && close()}>
      <DialogContent className="flex max-h-[90vh] max-w-2xl flex-col" aria-describedby={undefined} onOpenAutoFocus={(event) => { event.preventDefault(); document.getElementById("raise-value")?.focus(); }}>
        <DialogTitle>Raise salaries</DialogTitle>
        <div className="mt-5 flex flex-wrap items-end gap-4">
          <FormField label="From" htmlFor="raise-from" required><MonthInput id="raise-from" className="w-44" value={from} onValueChange={setFrom} /></FormField>
          <FormField label="Raise the basic salary by" htmlFor="raise-value">
            <div className="flex gap-2">
              <Input id="raise-value" inputMode="decimal" className="money w-24 text-right" value={value} onChange={(event) => { setValue(event.target.value); setTyped({}); }} />
              <SegmentedControl ariaLabel="Raise by" value={by} onValueChange={(next) => { setBy(next as typeof by); setTyped({}); }} options={[{ value: "percent", label: "%" }, { value: "amount", label: currency }]} />
            </div>
          </FormField>
          <FormField label="Reason" htmlFor="raise-reason" className="min-w-40 flex-1"><Input id="raise-reason" maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} /></FormField>
        </div>
        <div className="data-panel mt-4 min-h-24 flex-1 [--table-max-height:50vh]">
          <table className="data-table">
            <thead><tr><th className="w-9"><span className="sr-only">Raise</span></th><th>Employee</th><th className="text-right!">Basic until then</th><th className="w-36 text-right!">New basic</th><th className="text-right!">Monthly salary</th></tr></thead>
            <tbody>
              {paid.map((person) => (
                <tr key={person.employeeId}>
                  <td><Checkbox aria-label={`Raise ${person.name}`} checked={isTicked(person)} onCheckedChange={(on) => setTicked((current) => ({ ...current, [person.employeeId]: on === true }))} /></td>
                  <td>{person.name}{person.comingPeriod && <Badge tone="warning" className="ml-2">New salary from {periodLabel(person.comingPeriod)}</Badge>}</td>
                  <td className="money text-right text-muted-foreground">{money(person.basicMinor)}</td>
                  <td><Input aria-label={`New basic salary, ${person.name}`} inputMode="decimal" className="money ml-auto h-8 w-28 text-right" disabled={!isTicked(person)} value={isTicked(person) ? textOf(person) : ""} onChange={(event) => setTyped((current) => ({ ...current, [person.employeeId]: event.target.value }))} /></td>
                  <td className="money text-right">{money(person.monthlyMinor + (isTicked(person) ? amountOf(textOf(person), minorUnit) - person.basicMinor : 0))}</td>
                </tr>
              ))}
              {people === null && <tr><td colSpan={5} className="py-8 text-center text-sm text-muted-foreground">Loading…</td></tr>}
            </tbody>
          </table>
        </div>
        {people && paid.length < people.length && <p className="mt-2 text-sm text-muted-foreground">Left out, no basic salary in {periodLabel(from)}: {people.filter((person) => !person.basicMinor).slice(0, 5).map((person) => person.name).join(", ")}{people.length - paid.length > 5 && ` and ${people.length - paid.length - 5} more`}.</p>}
        {from < nextPeriod && from <= thisPeriod && (
          <div className="mt-3 flex items-center gap-1.5">
            <CheckboxField checked={payDifference} onCheckedChange={(next) => setPayDifference(next === true)} label="Pay the difference for months already posted" />
            <InfoTip label="About the difference">It is added to each employee&apos;s next payslip, where you can still change it.</InfoTip>
          </div>
        )}
        <FormError message={error} />
        <div className="mt-5 flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">Each month <span className="money font-semibold text-foreground">{more >= 0 ? "+" : ""}{money(more)}</span></p>
          <div className="flex gap-2">
            <Button press variant="ghost" onClick={close}>Cancel</Button>
            <Button press loading={saving} disabled={!changed.length} onClick={() => void save()}>Save ({changed.length})</Button>
          </div>
        </div>
      </DialogContent>
    </DialogRoot>
    {dialog}
    </>
  );
}
