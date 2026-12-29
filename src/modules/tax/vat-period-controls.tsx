"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  addVatAdjustmentAction,
  createVatPeriodAction,
  fileVatPeriodExternallyAction,
  finalizeVatPeriodAction,
  prepareVatPeriodAction,
  reopenVatPeriodAction,
} from "./actions";
import { addDaysIso, isDateOnly } from "@/core/dates";
import { Select } from "@/components/ui/select";
import { getBusinessTodayIso } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";

const ADJUSTMENT_TYPE_OPTIONS = [
  { value: "output_vat_adjustment", label: "Output VAT adjustment" },
  { value: "input_vat_adjustment", label: "Input VAT adjustment" },
];


export function NewVatPeriodForm({ businessId }: { businessId: string }) {
  const router = useRouter();
  const [values, setValues] = useState({ periodReference: "", startDate: "", endDate: "", filingDueDate: "", notes: "" });
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function create() {
    setPending(true);
    setError("");
    const result = await saveAnswer(createVatPeriodAction(businessId, values));
    setPending(false);
    if (result.error) return setError(result.error);
    router.push(`/b/${businessId}/tax/vat/periods/${result.id}`);
  }

  return <section className="rounded-lg border border-border bg-surface-raised p-4">
    <h2 className="font-semibold">New VAT period</h2>
    <div className="mt-4 grid gap-3 md:grid-cols-4">
      <div className="space-y-1"><Label htmlFor="vat-period-reference" required>Reference</Label><Input id="vat-period-reference" value={values.periodReference} onChange={(event) => setValues((current) => ({ ...current, periodReference: event.target.value }))} /></div>
      <div className="space-y-1"><Label htmlFor="vat-period-start" required>Start</Label><Input id="vat-period-start" type="date" value={values.startDate} onChange={(event) => setValues((current) => ({ ...current, startDate: event.target.value }))} /></div>
      <div className="space-y-1"><Label htmlFor="vat-period-end" required>End</Label><Input id="vat-period-end" type="date" value={values.endDate} onChange={(event) => setValues((current) => ({ ...current, endDate: event.target.value, filingDueDate: isDateOnly(event.target.value) ? addDaysIso(event.target.value, 28) : "" }))} /></div>
      <div className="space-y-1"><Label htmlFor="vat-period-due" required>Filing due</Label><Input id="vat-period-due" type="date" value={values.filingDueDate} onChange={(event) => setValues((current) => ({ ...current, filingDueDate: event.target.value }))} /></div>
    </div>
    {error && <p role="alert" className="field-error mt-3">{error}</p>}
    <div className="mt-4 flex justify-end"><Button type="button" onClick={create} loading={pending}>Create period</Button></div>
  </section>;
}

export function VatWorkflowControls({ businessId, periodId, status, isAdmin }: { businessId: string; periodId: string; status: string; isAdmin: boolean }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [filedAt, setFiledAt] = useState(getBusinessTodayIso());
  const [reference, setReference] = useState("");
  const [pending, setPending] = useState(false);

  async function run(action: () => Promise<{ error?: string }>, success: string) {
    setPending(true);
    setError("");
    const result = await saveAnswer(action());
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success(success);
    router.refresh();
  }

  return <section className="rounded-lg border border-border bg-surface-raised p-4">
    <h2 className="font-semibold">Period status</h2>
    <p className="mt-1 text-sm text-muted-foreground">Finalizing locks VAT transactions in this period.</p>
    <div className="mt-4 flex flex-wrap gap-2">
      {(["open", "reopened"].includes(status)) && <Button press type="button" variant="secondary" disabled={pending} onClick={() => run(() => prepareVatPeriodAction(businessId, periodId), "Period marked prepared")}>Mark prepared</Button>}
      {(["open", "prepared", "reopened"].includes(status)) && isAdmin && <Button type="button" disabled={pending} onClick={() => run(() => finalizeVatPeriodAction(businessId, periodId), "VAT period finalized and locked")}>Finalize period</Button>}
    </div>
    {!isAdmin && <p className="mt-3 text-xs text-muted-foreground">Only administrators can finalize, reopen or mark a period as filed, or add adjustments.</p>}
    {(["finalized", "filed_externally"].includes(status)) && isAdmin && <div className="mt-4 grid gap-3 md:grid-cols-[1fr_auto] md:items-end"><div className="space-y-1"><Label htmlFor="vat-reopen-reason" required>Reason for reopening</Label><Input id="vat-reopen-reason" value={reason} onChange={(event) => setReason(event.target.value)} /></div><Button press type="button" variant="secondary" disabled={pending} onClick={() => run(() => reopenVatPeriodAction(businessId, periodId, { reason }), "VAT period reopened")}>Reopen period</Button></div>}
    {status === "finalized" && isAdmin && <div className="mt-5 border-t border-border pt-4">
      <h3 className="text-sm font-medium">Mark as filed externally</h3>
      <p className="mt-1 text-xs text-muted-foreground">This only records that you filed on EmaraTax. Nothing is sent to the FTA.</p>
      <div className="mt-3 grid gap-3 md:grid-cols-[180px_1fr_auto] md:items-end">
        <div className="space-y-1"><Label htmlFor="vat-filed-at" required>Filing date</Label><Input id="vat-filed-at" type="date" value={filedAt} onChange={(event) => setFiledAt(event.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="vat-filing-reference">Filing reference</Label><Input id="vat-filing-reference" value={reference} onChange={(event) => setReference(event.target.value)} /></div>
        <Button type="button" disabled={pending} onClick={() => run(() => fileVatPeriodExternallyAction(businessId, periodId, { filedAt, filingReference: reference }), "Period marked as filed")}>Mark as filed externally</Button>
      </div>
    </div>}
    {error && <p role="alert" className="field-error mt-3">{error}</p>}
  </section>;
}

export function VatAdjustmentForm({ businessId, periodId, disabled }: { businessId: string; periodId: string; disabled: boolean }) {
  const router = useRouter();
  const [values, setValues] = useState({ reportBucket: "output_vat_adjustment", amount: "0.00", vatAmount: "0.00", reason: "", reference: "" });
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  if (disabled) return null;

  async function add() {
    setPending(true);
    setError("");
    const result = await saveAnswer(addVatAdjustmentAction(businessId, periodId, values));
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success("VAT adjustment added with audit metadata");
    setValues({ reportBucket: "output_vat_adjustment", amount: "0.00", vatAmount: "0.00", reason: "", reference: "" });
    router.refresh();
  }

  return <section className="rounded-lg border border-border bg-surface-raised p-4">
    <h2 className="font-semibold">Manual VAT adjustment</h2>
    <div className="mt-4 grid gap-3 md:grid-cols-5">
      <div className="space-y-1"><Label htmlFor="vat-adjustment-type" required>Adjustment type</Label><Select id="vat-adjustment-type" ariaLabel="Adjustment type" value={values.reportBucket} onValueChange={(value) => setValues((current) => ({ ...current, reportBucket: value }))} options={ADJUSTMENT_TYPE_OPTIONS} /></div>
      <div className="space-y-1"><Label htmlFor="vat-adjustment-net" required>Net amount</Label><Input id="vat-adjustment-net" value={values.amount} onChange={(event) => setValues((current) => ({ ...current, amount: event.target.value }))} type="number" inputMode="text" /></div>
      <div className="space-y-1"><Label htmlFor="vat-adjustment-vat" required>VAT amount</Label><Input id="vat-adjustment-vat" value={values.vatAmount} onChange={(event) => setValues((current) => ({ ...current, vatAmount: event.target.value }))} type="number" inputMode="text" /></div>
      <div className="space-y-1"><Label htmlFor="vat-adjustment-reason" required>Reason</Label><Input id="vat-adjustment-reason" value={values.reason} onChange={(event) => setValues((current) => ({ ...current, reason: event.target.value }))} /></div>
      <div className="space-y-1"><Label htmlFor="vat-adjustment-reference">Reference</Label><Input id="vat-adjustment-reference" value={values.reference} onChange={(event) => setValues((current) => ({ ...current, reference: event.target.value }))} /></div>
    </div>
    {error && <p role="alert" className="field-error mt-3">{error}</p>}
    <div className="mt-3 flex justify-end"><Button press type="button" variant="secondary" disabled={pending} onClick={add}>Add adjustment</Button></div>
  </section>;
}
