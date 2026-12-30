"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus } from "lucide-react";
import { FormError } from "@/components/form-error";
import { ListRowActions } from "@/components/list-row-actions";
import { SimpleList, type SimpleListFilter } from "@/components/simple-list";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDate } from "@/core/format";
import { toast } from "@/lib/toast";
import { deleteLeaveAction, saveLeaveAction } from "../actions/payroll-actions";
import { LEAVE_TYPE_LABELS, LEAVE_TYPES } from "../payroll-input";
import { heldInBalance, leaveAtStartOf, outsideEmployment, type LeaveBalance, type LeaveEmployee, type LeavePaidOut } from "../leave-balance";
import type { LeaveRow } from "../services/leave-service";
import { daysOf, leaveDays } from "./money-text";
import { saveAnswer } from "@/lib/action-result";

type Draft = { id?: string; type: LeaveRow["type"]; fromDate: string; toDate: string; days: string; /** Annual leave left before this leave, asked while no balance is known. */ leftBefore?: string; notes: string };
const calendarDays = (from: string, to: string) => (from && to && to >= from ? Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 : 0);
const TYPE_FILTER: SimpleListFilter<LeaveRow>[] = [{ key: "type", label: "Type", all: "All types", options: LEAVE_TYPES.map((value) => ({ value, label: LEAVE_TYPE_LABELS[value] })), matches: (row, value) => row.type === value }];
/** Days of a balance as typed, below zero too; null when it is no number. */
function balanceMicros(text: string) {
  const plain = text.trim().replace(/^-/, "");
  return /^\d{1,3}(\.\d{1,2})?$/.test(plain) ? daysOf(plain) * (text.trim().startsWith("-") ? -1 : 1) : null;
}
const searchText = (row: LeaveRow) => `${LEAVE_TYPE_LABELS[row.type]} ${row.notes ?? ""}`;
const dateOf = (row: LeaveRow) => row.fromDate;

/** The leave tab: what is left of the annual leave, with the sum behind it, and every leave taken. */
export function EmployeeLeave({ businessId, employee, rows, balance, paidOut, today, serverSnapshot }: {
  businessId: string;
  employee: LeaveEmployee & { name: string };
  rows: LeaveRow[];
  balance: LeaveBalance | null;
  /** Days paid out on payslips. */
  paidOut: LeavePaidOut[];
  today: string;
  serverSnapshot?: ColumnVisibility;
}) {
  const { id: employeeId } = employee;
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [leftNow, setLeftNow] = useState("");
  const isBalance = draft?.type === "balance";
  const asksLeft = !balance && draft?.type === "annual";
  const hasLeft = employee.leavingDate !== null && employee.leavingDate < today;
  /** The day the balance is asked for: today, or the last working day of somebody who left. */
  const countedOn = hasLeft ? employee.leavingDate! : today;
  /** Oldest first, as the balance counts them. */
  const entries = useMemo(() => [...rows].reverse(), [rows]);
  /** What a balance entered for a day says as things are: saved unchanged, it changes nothing. */
  const balanceOn = (day: string) => {
    const micros = day ? leaveAtStartOf(employee, entries, paidOut, day) : null;
    return micros === null ? "" : leaveDays(micros);
  };
  const change = (next: Partial<Draft>) => setDraft((current) => {
    if (!current) return current;
    const merged = { ...current, ...next };
    if (merged.type === "balance") return next.fromDate !== undefined && !current.id && current.days === balanceOn(current.fromDate) ? { ...merged, days: balanceOn(merged.fromDate) } : merged;
    if (next.fromDate && merged.toDate < merged.fromDate) merged.toDate = merged.fromDate;
    // Other dates are other days: they are counted again, also after half a day was typed.
    return next.fromDate === undefined && next.toDate === undefined ? merged : { ...merged, days: String(calendarDays(merged.fromDate, merged.toDate) || "") };
  });
  const balanceProblem = (day: string): { fromDate?: string; toDate?: string } => {
    const outside = outsideEmployment(employee, day, day);
    return { fromDate: outside.fromDate ?? outside.toDate };
  };
  const [opened, setOpened] = useState<Draft | null>(null);
  const moved = draft && (!draft.id || draft.fromDate !== opened?.fromDate || (!isBalance && draft.toDate !== opened?.toDate));
  /** Said as soon as the dates stand there, not after Save. */
  const wrong = !moved ? {} : isBalance ? balanceProblem(draft.fromDate) : draft.fromDate && draft.toDate && draft.toDate < draft.fromDate ? { toDate: "The last day is before the first day." } : outsideEmployment(employee, draft.fromDate, draft.toDate);
  const open = (next: Draft) => { setError(""); setOpened(next); setDraft(next); };

  const close = () => { setError(""); setDraft(null); };
  async function send(input: Parameters<typeof saveLeaveAction>[1], isBalance: boolean) {
    setError("");
    setSaving(true);
    const result = await saveAnswer(saveLeaveAction(businessId, input));
    setSaving(false);
    if (result.error) return setError(Object.values(result.fieldErrors ?? {}).flat()[0] ?? result.error);
    toast.success(isBalance ? "Balance saved" : "Leave saved");
    setDraft(null);
    setLeftNow("");
    router.refresh();
  }
  async function save() {
    if (!draft) return;
    if (wrong.fromDate ?? wrong.toDate) return document.getElementById(wrong.fromDate ? "leave-from" : "leave-to")?.focus();
    const micros = isBalance ? balanceMicros(draft.days) : daysOf(draft.days);
    const leftBefore = asksLeft && draft.leftBefore?.trim() ? balanceMicros(draft.leftBefore) : undefined;
    if (micros === null || leftBefore === null) return setError("Enter the number of days.");
    if (!isBalance && !micros) return setError("Enter at least half a day.");
    await send({ id: draft.id, employeeId, type: draft.type, fromDate: draft.fromDate, toDate: isBalance ? draft.fromDate : draft.toDate, daysMicros: micros, leftBeforeMicros: leftBefore, notes: draft.notes }, isBalance);
  }
  /** The one question while the balance is not known. */
  async function saveLeftNow() {
    const micros = balanceMicros(leftNow);
    if (micros === null) return setError("Enter the number of days.");
    await send({ employeeId, type: "balance", fromDate: countedOn, toDate: countedOn, daysMicros: micros }, true);
  }
  const askToDelete = (row: LeaveRow) => ask({
    title: row.type === "balance" ? "Delete this balance?" : "Delete this leave?", description: "This can't be undone.", confirmLabel: "Delete", tone: "danger",
    onConfirm: async () => {
      const result = await saveAnswer(deleteLeaveAction(businessId, row.id));
      if (result.error) throw new Error(result.error);
      toast.success("Deleted");
      router.refresh();
    },
  });

  const columns = useMemo(() => [
    { accessorKey: "type", header: "Leave", enableHiding: false, cell: ({ row }: any) => {
      const held = heldInBalance(employee, entries, balance, row.original);
      return <><span className="font-medium">{LEAVE_TYPE_LABELS[row.original.type as LeaveRow["type"]]}</span>{held && <span className="block text-xs text-muted-foreground">{held.micros < row.original.daysMicros ? `${leaveDays(held.micros)} days in` : "In"} the balance of {formatDate(held.day)}</span>}</>;
    } },
    { accessorKey: "fromDate", header: "From", cell: ({ row }: any) => formatDate(row.original.fromDate) },
    { accessorKey: "toDate", header: "To", cell: ({ row }: any) => (row.original.type === "balance" ? "—" : formatDate(row.original.toDate)) },
    { accessorKey: "daysMicros", header: "Days", meta: { numeric: true }, cell: ({ row }: any) => <span className="tabular">{row.original.daysMicros / 1_000_000}</span> },
    { accessorKey: "notes", header: "Notes", meta: { className: "text-muted-foreground" }, cell: ({ row }: any) => row.original.notes || "—" },
    {
      id: "actions", header: () => <span className="sr-only">Actions</span>, enableSorting: false, enableHiding: false, meta: { className: "w-20 text-right" },
      cell: ({ row: { original: row } }: any) => <ListRowActions name={LEAVE_TYPE_LABELS[row.type as LeaveRow["type"]]} deletePermission="edit" onEdit={() => open({ id: row.id, type: row.type, fromDate: row.fromDate, toDate: row.toDate, days: String(row.daysMicros / 1_000_000), notes: row.notes ?? "" })} onDelete={() => askToDelete(row)} />,
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the actions only use the row they are given
  ], [balance, employee, entries]);
  // Of somebody who left, the last days they worked; of somebody still to start, the first.
  const firstDay = hasLeft ? employee.leavingDate! : employee.joiningDate && employee.joiningDate > today ? employee.joiningDate : today;
  const enteredMicros = balance ? 0 : rows.reduce((total, row) => (row.type === "annual" ? total + row.daysMicros : total), 0);
  const newLeave: Draft = { type: "annual", fromDate: firstDay, toDate: firstDay, days: "1", notes: "" };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-5 py-4">
        {balance ? (
          <div>
            <p className="text-sm"><span className={balance.leftMicros < 0 ? "tabular text-lg font-semibold text-danger" : "tabular text-lg font-semibold"}>{leaveDays(balance.leftMicros)} days</span> of annual leave left</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {[
                balance.isSet && `${leaveDays(balance.openingMicros)} on ${formatDate(balance.since)}`,
                balance.since <= today && `${leaveDays(balance.earnedMicros)} earned${balance.isSet ? "" : ` since ${formatDate(balance.since)}`}, ${leaveDays(balance.takenMicros)} taken`,
                balance.paidOutMicros > 0 && `${leaveDays(balance.paidOutMicros)} paid out`,
                balance.bookedMicros > 0 && `${leaveDays(balance.bookedMicros)} booked`,
              ].filter(Boolean).join(", ")}
            </p>
            {balance.later.map((entry) => (
              <p key={entry.since} className="mt-0.5 text-xs text-muted-foreground">Set to {leaveDays(entry.openingMicros)} on {formatDate(entry.since)}{entry.bookedMicros > 0 && `, ${leaveDays(entry.bookedMicros)} booked, ${leaveDays(entry.leftMicros)} left`}</p>
            ))}
          </div>
        ) : (
          <form className="space-y-1.5" noValidate onSubmit={(event) => { event.preventDefault(); void saveLeftNow(); }}>
            <Label htmlFor="leave-left-now">{hasLeft ? `How many days of annual leave were left on ${formatDate(countedOn)}?` : "How many days of annual leave are left today?"}</Label>
            <div className="flex items-center gap-2">
              <Input id="leave-left-now" inputMode="decimal" className="tabular w-24" value={leftNow} onChange={(event) => setLeftNow(event.target.value)} />
              <Button press type="submit" permission="create" variant="secondary" loading={saving && !draft}>Save</Button>
            </div>
            {enteredMicros > 0 && <p className="text-xs text-muted-foreground">{leaveDays(enteredMicros)} {enteredMicros === 1_000_000 ? "day" : "days"} entered, not taken off yet</p>}
            {!draft && <FormError message={error} />}
          </form>
        )}
        <div className="flex gap-2">
          {balance && <Button permission="create" variant="secondary" size="sm" onClick={() => open({ type: "balance", fromDate: countedOn, toDate: countedOn, days: balanceOn(countedOn), notes: "" })}>Set balance</Button>}
          <Button permission="create" size="sm" onClick={() => open(newLeave)}><CalendarPlus className="size-4" /> Add leave</Button>
        </div>
      </div>
      {rows.length > 0 && <SimpleList storageKey="employee-leave" businessId={businessId} serverSnapshot={serverSnapshot} rows={rows} columns={columns} noun="leave" searchText={searchText} filters={TYPE_FILTER} dateOf={dateOf} minWidth="min-w-table-md"
        csv={[{ header: "Leave", accessorFn: (row) => LEAVE_TYPE_LABELS[row.type] }, { header: "From", accessorKey: "fromDate" }, { header: "To", accessorKey: "toDate" }, { header: "Days", accessorFn: (row) => String(row.daysMicros / 1_000_000) }, { header: "Notes", accessorFn: (row) => row.notes ?? "" }]} />}
      <DialogRoot unsaved={draft !== null && !saving && JSON.stringify(draft) !== JSON.stringify(opened)} open={draft !== null} onOpenChange={(value) => !value && close()}>
        <DialogContent aria-describedby={undefined} onOpenAutoFocus={(event) => { event.preventDefault(); document.getElementById(isBalance ? "leave-days" : "leave-type")?.focus(); }}>
          <DialogTitle>{isBalance ? "Annual leave left" : draft?.id ? "Edit leave" : "Add leave"}</DialogTitle>
          <form onSubmit={(event) => { event.preventDefault(); void save(); }} noValidate>
          {draft && (
            <div className="mt-5 space-y-4">
              {!isBalance && (
                <FormField label="Leave" htmlFor="leave-type" required info="Paid leave changes nothing on the payslip. Unpaid days come off the pay of their month by themselves, or off the next payslip when that month is posted already. Sick leave by law: 15 days a year at full pay, then 30 at half pay, then 45 unpaid.">
                  <Select id="leave-type" value={draft.type} onValueChange={(type) => change({ type: type as LeaveRow["type"] })} options={LEAVE_TYPES.map((value) => ({ value, label: LEAVE_TYPE_LABELS[value] }))} />
                </FormField>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={isBalance ? "On" : "First day"} htmlFor="leave-from" required error={wrong.fromDate}><Input id="leave-from" type="date" value={draft.fromDate} onChange={(event) => change({ fromDate: event.target.value })} /></FormField>
                {!isBalance && <FormField label="Last day" htmlFor="leave-to" required error={wrong.toDate}><Input id="leave-to" type="date" value={draft.toDate} onChange={(event) => change({ toDate: event.target.value })} /></FormField>}
                <FormField label="Days" htmlFor="leave-days" required info={isBalance ? "Days left at the start of that day. Leave from that day on, booked leave too, comes off by itself." : "Calendar days, weekends and public holidays included, as the law counts them."}><Input id="leave-days" inputMode="decimal" className="tabular" value={draft.days} onChange={(event) => change({ days: event.target.value })} /></FormField>
              </div>
              {asksLeft && <FormField label="Days left before this leave" htmlFor="leave-left-before"><Input id="leave-left-before" inputMode="decimal" className="tabular w-24" value={draft.leftBefore ?? ""} onChange={(event) => change({ leftBefore: event.target.value })} /></FormField>}
              <FormField label="Notes" htmlFor="leave-notes"><Input id="leave-notes" maxLength={500} value={draft.notes} onChange={(event) => change({ notes: event.target.value })} /></FormField>
              <FormError message={error} />
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <Button press type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button press type="submit" permission="save" loading={saving}>Save</Button>
          </div>
          </form>
        </DialogContent>
      </DialogRoot>
      {dialog}
    </div>
  );
}
