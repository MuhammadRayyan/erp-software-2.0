"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, LoaderCircle, NotebookPen, RotateCcw } from "lucide-react";
import { FormError } from "@/components/form-error";
import { useActionPermission } from "@/components/permissions-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import Link from "@/components/ui/link";
import { Select } from "@/components/ui/select";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetRoot, SheetTitle } from "@/components/ui/sheet";
import { formatAmount, formatDate, formatMoney } from "@/core/format";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { deleteDraftPayslipAction, getMonthPayAction, saveEntriesAction } from "../actions/payroll-actions";
import { unpaidLeaveMinor } from "../payroll-rules";
import { periodLabel } from "../payroll-periods";
import { NO_BASIC, overtimeEntry, overtimeHelp, overtimeMinor, overtimeSum } from "../overtime";
import type { MonthItem, MonthPayBox, MonthPayDetail } from "../services/payroll-month-service";
import { amountOf, amountText, daysOf, readAmount, readDays } from "./money-text";
import { PaidTooMuchNotice } from "./paid-too-much";

type Typed = { amount: string; note: string; /** Of overtime: they fill in the amount, which can be typed over. */ hours: string };

/**
 * One person's pay for a month: the salary as it is, and boxes for what is
 * different this month. Nothing is made yet, so it can be changed until the
 * payslip is posted. The arrows go through everyone in the list, saving on
 * the way; the list takes the focus back when it closes.
 */
export function MonthPaySheet({ businessId, employeeId, period, currency, minorUnit, order, onOpen, onClose }: {
  businessId: string;
  employeeId: string;
  period: string;
  currency: string;
  minorUnit: number;
  /** The employees of the list, in its order. */
  order: string[];
  onOpen: (employeeId: string) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const canType = useActionPermission("create");
  const [pay, setPay] = useState<MonthPayDetail | null>(null);
  const [added, setAdded] = useState<MonthItem[]>([]);
  const [typed, setTyped] = useState<Record<string, Typed>>({});
  const [days, setDays] = useState<string | null>(null);
  const [advances, setAdvances] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const base = `/b/${businessId}/payroll`;
  const money = (minor: number) => formatMoney(minor, currency, minorUnit);

  useEffect(() => {
    let left = false;
    void getMonthPayAction(businessId, employeeId, period).then((result) => {
      if (left) return;
      if (result.error || !result.pay) setError(result.error ?? "The pay could not be read.");
      else setPay(result.pay);
    });
    return () => { left = true; };
  }, [businessId, employeeId, period]);

  const boxes = useMemo<MonthPayBox[]>(() => [...pay?.boxes ?? [], ...added.map((item) => ({ ...item, amountMinor: 0, hoursMicros: 0, note: null }))], [added, pay]);
  const valueOf = (box: MonthPayBox): Typed => typed[box.id] ?? { amount: amountText(box.amountMinor, minorUnit), note: box.note ?? "", hours: box.hoursMicros ? String(box.hoursMicros / 1_000_000) : "" };
  const basic = pay?.row.basicMinor ?? 0;
  /** What hours are worth; an emptied amount is worth that again. */
  const worthOf = (box: MonthPayBox, hours: string) => (box.rateBasisPoints ? overtimeMinor(basic, daysOf(hours), box.rateBasisPoints) : 0);
  const amountIn = (box: MonthPayBox) => amountOf(valueOf(box).amount, minorUnit) || worthOf(box, valueOf(box).hours);
  const daysValue = days ?? (pay?.unpaidDaysMicros ? String(pay.unpaidDaysMicros / 1_000_000) : "");
  const advanceValue = (id: string, minor: number) => advances[id] ?? amountText(minor, minorUnit);
  const body = useRef<HTMLFormElement>(null);
  const loaded = pay !== null;
  // The first box, not a button at the bottom, also after going on to the next person.
  useEffect(() => { if (loaded) body.current?.querySelector<HTMLInputElement>("input:not([disabled])")?.focus(); }, [loaded]);
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const dirty = days !== null || Object.keys(typed).length > 0 || Object.keys(advances).length > 0;

  const unpaidMinor = pay ? unpaidLeaveMinor(pay.leave, daysOf(daysValue) / 1_000_000) : 0;
  const net = !pay ? 0 : !pay.row.payslip ? pay.lines.reduce((sum, line) => sum + (line.type === "earnings" ? line.amountMinor : -line.amountMinor), 0)
    + boxes.reduce((sum, box) => (box.unit === "days" ? sum - unpaidMinor : sum + (box.type === "earnings" ? 1 : -1) * amountIn(box)), 0)
    - pay.advances.reduce((sum, advance) => sum + amountOf(advanceValue(advance.id, advance.deductionMinor), minorUnit), 0) : pay.row.netMinor;

  const entryOf = (box: MonthPayBox, { amount, hours }: Typed) => {
    const amountMinor = readAmount(amount, minorUnit, box.name);
    return box.unit === "hours" && basic ? overtimeEntry(basic, readDays(hours, box.name), box.rateBasisPoints!, amountMinor) : { amountMinor };
  };
  const place = order.indexOf(employeeId);
  const [before, after] = [order[place - 1], place >= 0 ? order[place + 1] : undefined];

  async function save() {
    if (!pay || !dirty) return true;
    setError("");
    let row;
    try {
      if (days?.trim() && !daysOf(days) && Number(days) !== 0) throw new Error("Enter the days of unpaid leave as a number, like 2 or 1.5.");
      row = {
        employeeId,
        items: Object.fromEntries(boxes.filter((box) => typed[box.id]).map((box) => [box.id, { ...entryOf(box, typed[box.id]), note: typed[box.id].note }])),
        unpaidDaysMicros: days === null ? null : daysOf(days),
        advances: Object.fromEntries(pay.advances.filter((advance) => advances[advance.id] !== undefined).map((advance) => [advance.id, readAmount(advances[advance.id], minorUnit, `Advance ${advance.advanceNumber}`)])),
      };
    } catch (problem) {
      setError(actionErrorMessage(problem, "Check the amounts."));
      return false;
    }
    setSaving(true);
    const result = await saveAnswer(saveEntriesAction(businessId, { period, rows: [row] }));
    setSaving(false);
    if (result.error) {
      setError(result.error);
      return false;
    }
    router.refresh();
    return true;
  }
  const go = async (next: string | undefined) => { if (next && await save()) onOpen(next); };

  const startAgain = () => ask({
    title: `Delete draft ${pay!.row.payslip!.number}?`,
    description: "It was made by hand. The pay is then worked out again from the salary, the leave and the advances.",
    confirmLabel: "Delete draft",
    tone: "danger",
    onConfirm: async () => {
      const result = await saveAnswer(deleteDraftPayslipAction(businessId, pay!.row.payslip!.id));
      if (result.error) throw new Error(result.error);
      toast.success("Draft deleted");
      router.refresh();
      onClose();
    },
  });

  const editable = Boolean(pay && !pay.row.payslip && canType);
  /** What was wrong is said again on Save, if it still is. */
  const typing = () => { if (error) setError(""); };
  const type = (id: string, change: Partial<Typed>, now: Typed) => { typing(); setTyped((current) => ({ ...current, [id]: { ...now, ...change } })); };
  const boxRow = (box: MonthPayBox) => {
    const value = valueOf(box);
    const inputId = `month-${box.id}`;
    const isDays = box.unit === "days";
    const hours = box.unit === "hours" && basic ? daysOf(value.hours) : 0;
    const showNote = !isDays && (notes.has(box.id) || Boolean(value.note));
    return (
      <div key={box.id} className="py-1.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <label htmlFor={inputId} className="min-w-0 text-sm">
              {box.name}{isDays && " (days)"}
              {hours > 0 && <span className="tabular block text-xs text-muted-foreground">{overtimeSum(basic, hours, box.rateBasisPoints!, amountIn(box), (minor) => formatAmount(minor, currency, minorUnit))}</span>}
              {box.unit === "hours" && !basic && <span className="block text-xs text-muted-foreground">{NO_BASIC}</span>}
              {isDays && unpaidMinor > 0 && <span className="money block text-xs text-muted-foreground">-{money(unpaidMinor)}</span>}
            </label>
            {box.unit === "hours" && <InfoTip label={`About ${box.name}`}>{overtimeHelp(box.id, box.rateBasisPoints!)}</InfoTip>}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!isDays && editable && !showNote && value.amount.trim() && (
              <Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label={`Note for ${box.name}`} title="Add a note" onClick={() => setNotes((current) => new Set(current).add(box.id))}><NotebookPen className="size-3.5" /></Button>
            )}
            {box.unit === "hours" && basic > 0 && (
              <label className="flex items-center gap-1 text-xs text-muted-foreground">
                <Input aria-label={`Hours, ${box.name}`} inputMode="decimal" className="tabular h-8 w-14 text-right" disabled={!editable} value={value.hours} onChange={(event) => type(box.id, { hours: event.target.value, amount: amountText(worthOf(box, event.target.value), minorUnit) }, value)} /> h
              </label>
            )}
            <Input id={inputId} inputMode="decimal" className="money h-8 w-28 text-right" disabled={!editable} value={isDays ? daysValue : value.amount}
              onChange={(event) => (isDays ? (typing(), setDays(event.target.value)) : type(box.id, { amount: event.target.value }, value))} />
          </div>
        </div>
        {showNote && <Input aria-label={`Note for ${box.name}`} className="mt-1.5 h-8" maxLength={120} disabled={!editable} value={value.note} onChange={(event) => type(box.id, { note: event.target.value }, value)} />}
      </div>
    );
  };
  const lineRow = (line: { description: string; type: string; amountMinor: number }, index: number) => (
    <div key={index} className="flex justify-between gap-4 py-1.5 text-sm"><span>{line.description}</span><span className="money">{line.type === "deduction" && "-"}{money(line.amountMinor)}</span></div>
  );
  const side = (which: "earnings" | "deduction") => {
    const lines = pay!.lines.filter((line) => line.type === which);
    const own = boxes.filter((box) => box.type === which);
    const owed = which === "deduction" ? pay!.advances : [];
    if (!lines.length && !own.length && !owed.length) return null;
    return (
      <section aria-label={which === "earnings" ? "Earnings" : "Deductions"} className="border-t border-border pt-3 first:border-t-0 first:pt-0">
        <h3 className="mb-1 text-sm font-semibold">{which === "earnings" ? "Earnings" : "Deductions"}</h3>
        {lines.map(lineRow)}
        {own.map(boxRow)}
        {owed.map((advance) => (
          <div key={advance.id} className="flex items-center justify-between gap-3 py-1.5">
            <label htmlFor={`month-${advance.id}`} className="min-w-0 text-sm">
              Advance {advance.advanceNumber}
              <span className="block text-xs text-muted-foreground">{formatDate(advance.date)} · {money(advance.balanceMinor)} left</span>
            </label>
            <Input id={`month-${advance.id}`} inputMode="decimal" className="money h-8 w-28 shrink-0 text-right" disabled={!editable} value={advanceValue(advance.id, advance.deductionMinor)} onChange={(event) => { typing(); setAdvances((current) => ({ ...current, [advance.id]: event.target.value })); }} />
          </div>
        ))}
      </section>
    );
  };

  return (
    <>
    <SheetRoot unsaved={dirty && !saving} open onOpenChange={(open) => !open && onClose()}>
      <SheetContent aria-describedby={undefined} onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => event.preventDefault()}>
        <form ref={body} className="flex min-h-0 flex-1 flex-col" noValidate onSubmit={async (event) => { event.preventDefault(); if (editable && dirty && await save()) onClose(); }}>
        <SheetHeader>
          <SheetTitle><Link href={`${base}/employees/${employeeId}`} className="hover:text-primary hover:underline">{pay?.row.name ?? "Pay"}</Link></SheetTitle>
          <SheetDescription asChild><div className="flex items-center gap-2">{periodLabel(period)}{pay?.row.days && ` · ${pay.row.days}`}{pay && <StatusBadge status={pay.row.status} />}</div></SheetDescription>
        </SheetHeader>
        <SheetBody>
          {!pay && !error && <div className="grid place-items-center py-16"><LoaderCircle className="size-5 animate-spin text-muted-foreground" aria-label="Loading" /></div>}
          <FormError message={error} />
          {pay?.row.tooMuch ? <PaidTooMuchNotice businessId={businessId} currency={currency} entries={[pay.row.tooMuch]} onVoided={onClose} /> : pay?.row.note && <Callout tone="warning">{pay.row.note}</Callout>}
          {pay && side("earnings")}
          {pay && side("deduction")}
          {editable && pay!.more.length > added.length && (
            <Select ariaLabel="Add an earning or deduction" value="" placeholder="Add an earning or deduction" onValueChange={(id) => setAdded((current) => [...current, pay!.more.find((item) => item.id === id)!])}
              options={pay!.more.filter((item) => !added.some((row) => row.id === item.id)).map((item) => ({ value: item.id, label: item.name, ...(item.type === "deduction" ? { badge: "Deduction" } : {}) }))} />
          )}
          {pay && (
            <dl className="space-y-1 border-t border-border pt-3 text-sm">
              <div className="flex justify-between text-base font-semibold"><dt>Net pay</dt><dd className={net < 0 ? "money text-danger" : "money"}>{money(net)}</dd></div>
              {pay.row.lastNetMinor !== null && <div className="flex justify-between text-muted-foreground"><dt>Last month</dt><dd className="money">{money(pay.row.lastNetMinor)}</dd></div>}
            </dl>
          )}
        </SheetBody>
        <SheetFooter className="justify-between">
          <div className="flex gap-1">
            <Button type="button" variant="ghost" size="icon" aria-label="Employee before" disabled={!before || saving} onClick={() => void go(before)}><ChevronLeft className="size-4" /></Button>
            <Button type="button" variant="ghost" size="icon" aria-label="Next employee" disabled={!after || saving} onClick={() => void go(after)}><ChevronRight className="size-4" /></Button>
          </div>
          <div className="flex gap-2">
            {pay?.row.payslip ? (
              <>
                {pay.row.status === "draft" && <Button type="button" permission="delete" variant="ghost" onClick={startAgain}><RotateCcw className="size-4" /> Start again</Button>}
                <Button asChild variant={pay.row.status === "draft" ? "primary" : "secondary"}><Link href={`${base}/payslips/${pay.row.payslip.id}`}>Open payslip</Link></Button>
              </>
            ) : <Button type="submit" permission="create" loading={saving} disabled={!dirty}>Save</Button>}
          </div>
        </SheetFooter>
        </form>
      </SheetContent>
    </SheetRoot>
    
    {confirmDialog}
    </>
  );
}
