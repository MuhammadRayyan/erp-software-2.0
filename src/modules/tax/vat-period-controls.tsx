"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { ListRowActions } from "@/components/list-row-actions";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { closingAhead } from "@/modules/accounting/closing-ahead";
import {
  addVatAdjustmentAction,
  createVatPeriodAction,
  deleteVatPeriodAction,
  fileVatPeriodExternallyAction,
  finalizeVatPeriodAction,
  prepareVatPeriodAction,
  removeVatAdjustmentAction,
  reopenVatPeriodAction,
  updateVatPeriodAction,
} from "./actions";
import { Select } from "@/components/ui/select";
import { countLabel, getBusinessTodayIso } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { focusFirstInvalidField } from "@/lib/form-errors";
import { FILED_TOO_LITTLE, vatDueDate, vatPeriodName } from "./vat-period-words";

const ADJUSTMENT_TYPE_OPTIONS = [
  { value: "output_vat_adjustment", label: "Output VAT adjustment" },
  { value: "input_vat_adjustment", label: "Input VAT adjustment" },
];

type Refusal = { error?: string; fieldErrors?: Record<string, string[]> };

/** What a refused action says: at the field it is about, otherwise under the form. */
function useRefusal() {
  const [refusal, setRefusal] = useState<Refusal>({});
  return {
    message: refusal.fieldErrors ? "" : refusal.error ?? "",
    of: (field: string) => refusal.fieldErrors?.[field]?.[0],
    clear: () => setRefusal({}),
    show: (result: Refusal) => {
      setRefusal({ error: result.error, fieldErrors: result.fieldErrors && Object.keys(result.fieldErrors).length ? result.fieldErrors : undefined });
      if (result.fieldErrors) focusFirstInvalidField(undefined);
    },
  };
}

type PeriodValues = { periodReference: string; startDate: string; endDate: string; filingDueDate: string };
const NO_PERIOD: PeriodValues = { periodReference: "", startDate: "", endDate: "", filingDueDate: "" };

/** Name and due date follow the dates until somebody types their own. */
function withDates(current: PeriodValues, dates: Partial<Pick<PeriodValues, "startDate" | "endDate">>): PeriodValues {
  const next = { ...current, ...dates };
  if (!current.periodReference || current.periodReference === vatPeriodName(current.startDate, current.endDate)) next.periodReference = vatPeriodName(next.startDate, next.endDate);
  if (!current.filingDueDate || current.filingDueDate === vatDueDate(current.endDate)) next.filingDueDate = vatDueDate(next.endDate);
  return next;
}

function PeriodFields({ values, onChange, errorOf }: { values: PeriodValues; onChange: (values: PeriodValues) => void; errorOf: (field: string) => string | undefined }) {
  return <>
    <FormField label="Start" htmlFor="vat-period-start" required error={errorOf("startDate")}><Input id="vat-period-start" type="date" value={values.startDate} onChange={(event) => onChange(withDates(values, { startDate: event.target.value }))} /></FormField>
    <FormField label="End" htmlFor="vat-period-end" required error={errorOf("endDate")}><Input id="vat-period-end" type="date" value={values.endDate} onChange={(event) => onChange(withDates(values, { endDate: event.target.value }))} /></FormField>
    <FormField label="Filing due" htmlFor="vat-period-due" required error={errorOf("filingDueDate")}><Input id="vat-period-due" type="date" value={values.filingDueDate} onChange={(event) => onChange({ ...values, filingDueDate: event.target.value })} /></FormField>
    <FormField label="Reference" htmlFor="vat-period-reference" required error={errorOf("periodReference")}><Input id="vat-period-reference" value={values.periodReference} onChange={(event) => onChange({ ...values, periodReference: event.target.value })} /></FormField>
  </>;
}

export function NewVatPeriodForm({ businessId }: { businessId: string }) {
  const router = useRouter();
  const [values, setValues] = useState(NO_PERIOD);
  const refusal = useRefusal();
  const [pending, setPending] = useState(false);

  async function create() {
    setPending(true);
    refusal.clear();
    const result = await saveAnswer(createVatPeriodAction(businessId, values));
    if (result.error) {
      setPending(false);
      return refusal.show(result);
    }
    router.push(`/b/${businessId}/tax/vat/periods/${result.id}`);
  }

  return <section className="rounded-lg border border-border bg-surface-raised p-4">
    <h2 className="font-semibold">New VAT period</h2>
    <div className="mt-4 grid gap-3 md:grid-cols-4"><PeriodFields values={values} onChange={setValues} errorOf={refusal.of} /></div>
    {refusal.message && <p role="alert" className="field-error mt-3">{refusal.message}</p>}
    <div className="mt-4 flex justify-end"><Button type="button" onClick={create} loading={pending}>Create period</Button></div>
  </section>;
}

/** Edit and Delete of a period that was never finalized: icons in the list, buttons on its page. */
export function VatPeriodActions({ businessId, period, adjustments, variant }: { businessId: string; period: PeriodValues & { id: string }; adjustments: number; variant: "row" | "page" }) {
  const router = useRouter();
  const { id, ...saved } = period;
  const [open, setOpen] = useState<"edit" | "delete" | null>(null);
  const [values, setValues] = useState<PeriodValues>(saved);
  const refusal = useRefusal();
  const [pending, setPending] = useState(false);

  const show = (which: "edit" | "delete") => {
    setValues(saved);
    refusal.clear();
    setOpen(which);
  };
  async function run() {
    setPending(true);
    refusal.clear();
    const result = await saveAnswer(open === "edit" ? updateVatPeriodAction(businessId, id, values) : deleteVatPeriodAction(businessId, id));
    setPending(false);
    if (result.error) return refusal.show(result);
    toast.success(open === "edit" ? "VAT period saved" : "VAT period deleted");
    if (open === "delete" && variant === "page") router.replace(`/b/${businessId}/tax/vat`);
    else router.refresh();
    setOpen(null);
  }

  return <>
    {variant === "row"
      ? <ListRowActions name={saved.periodReference} onEdit={() => show("edit")} onDelete={() => show("delete")} editPermission="view" deletePermission="view" />
      : <>
          <Button type="button" variant="secondary" onClick={() => show("edit")}><Pencil className="size-4" /> Edit</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="secondary" aria-label="More actions">More <MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end"><DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => show("delete")}><Trash2 className="size-4" /> Delete</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </>}
    <DialogRoot open={open === "edit"} onOpenChange={(next) => { if (!next && !pending) setOpen(null); }}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Edit VAT period</DialogTitle>
        <form className="mt-4 space-y-4" onSubmit={(event) => { event.preventDefault(); void run(); }}>
          <div className="grid gap-3 sm:grid-cols-2"><PeriodFields values={values} onChange={setValues} errorOf={refusal.of} /></div>
          {refusal.message && <p role="alert" className="field-error">{refusal.message}</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" disabled={pending} onClick={() => setOpen(null)}>Cancel</Button><Button type="submit" loading={pending}>Save changes</Button></div>
        </form>
      </DialogContent>
    </DialogRoot>
    <ConfirmDialog
      open={open === "delete"}
      onOpenChange={(next) => { if (!next) setOpen(null); }}
      title={`Delete ${saved.periodReference}?`}
      description={`${adjustments ? `${countLabel(adjustments, "adjustment")} on it will be deleted too. ` : ""}The invoices of these dates stay.`}
      confirmLabel="Delete"
      pending={pending}
      error={refusal.message}
      onConfirm={run}
    />
  </>;
}

/** The bin beside an adjustment. */
export function RemoveVatAdjustment({ businessId, periodId, adjustment }: { businessId: string; periodId: string; adjustment: { id: string; reason: string } }) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const remove = () => ask({
    title: `Take back “${adjustment.reason}”?`,
    description: "It stays in the history.",
    confirmLabel: "Take back",
    onConfirm: async () => {
      const result = await saveAnswer(removeVatAdjustmentAction(businessId, periodId, adjustment.id));
      if (result.error) throw new Error(result.error);
      toast.success("Adjustment taken back");
      router.refresh();
    },
  });
  return <><ListRowActions name={adjustment.reason} onDelete={remove} deletePermission="view" />{dialog}</>;
}

export function VatWorkflowControls({ businessId, periodId, status, endDate, isAdmin, mayPrepare }: { businessId: string; periodId: string; status: string; endDate: string; isAdmin: boolean; mayPrepare: boolean }) {
  const router = useRouter();
  const refusal = useRefusal();
  const [reason, setReason] = useState("");
  const [filedAt, setFiledAt] = useState(getBusinessTodayIso());
  const [reference, setReference] = useState("");
  const [pending, setPending] = useState(false);
  const { ask, dialog } = useConfirmDialog();

  async function run(action: () => Promise<Refusal>, success: string) {
    setPending(true);
    refusal.clear();
    const result = await saveAnswer(action());
    setPending(false);
    if (result.error) return refusal.show(result);
    toast.success(success);
    router.refresh();
  }

  function finalize() {
    const go = () => run(() => finalizeVatPeriodAction(businessId, periodId), "VAT period finalized and locked");
    const ahead = closingAhead(endDate, getBusinessTodayIso(), "nothing with VAT");
    if (!ahead) return void go();
    ask({ title: "Finalize already?", description: ahead, confirmLabel: "Finalize", tone: "warning", onConfirm: go });
  }

  return <section className="rounded-lg border border-border bg-surface-raised p-4">
    <h2 className="font-semibold">Period status</h2>
    <p className="mt-1 text-sm text-muted-foreground">Finalizing locks VAT transactions in this period.</p>
    <div className="mt-4 flex flex-wrap gap-2">
      {(["open", "reopened"].includes(status)) && mayPrepare && <Button press type="button" variant="secondary" disabled={pending} onClick={() => run(() => prepareVatPeriodAction(businessId, periodId), "Period marked prepared")}>Mark prepared</Button>}
      {(["open", "prepared", "reopened"].includes(status)) && mayPrepare && <Button type="button" disabled={pending} onClick={finalize}>Finalize period</Button>}
    </div>
    {!isAdmin && <p className="mt-3 text-xs text-muted-foreground">{mayPrepare ? "An administrator marks the return as filed." : "Someone with the right to post in General ledger & accounting prepares the return."}</p>}
    {(["finalized", "filed_externally"].includes(status)) && isAdmin && <>
      <div className="mt-4 grid gap-3 md:grid-cols-[1fr_auto] md:items-start">
        <FormField label="Reason for reopening" htmlFor="vat-reopen-reason" required error={refusal.of("reason")}><Input id="vat-reopen-reason" value={reason} onChange={(event) => setReason(event.target.value)} /></FormField>
        <Button press type="button" variant="secondary" className="md:mt-[26px]" disabled={pending} onClick={() => run(() => reopenVatPeriodAction(businessId, periodId, { reason }), "VAT period reopened")}>Reopen period</Button>
      </div>
      {status === "filed_externally" && <p className="mt-2 text-xs text-muted-foreground">{FILED_TOO_LITTLE}</p>}
    </>}
    {status === "finalized" && isAdmin && <div className="mt-5 border-t border-border pt-4">
      <h3 className="text-sm font-medium">Mark as filed externally</h3>
      <p className="mt-1 text-xs text-muted-foreground">This only records that you filed on EmaraTax. Nothing is sent to the FTA.</p>
      <div className="mt-3 grid gap-3 md:grid-cols-[180px_1fr_auto] md:items-start">
        <FormField label="Filing date" htmlFor="vat-filed-at" required error={refusal.of("filedAt")}><Input id="vat-filed-at" type="date" value={filedAt} onChange={(event) => setFiledAt(event.target.value)} /></FormField>
        <FormField label="Filing reference" htmlFor="vat-filing-reference" error={refusal.of("filingReference")}><Input id="vat-filing-reference" value={reference} onChange={(event) => setReference(event.target.value)} /></FormField>
        <Button type="button" className="md:mt-[26px]" disabled={pending} onClick={() => run(() => fileVatPeriodExternallyAction(businessId, periodId, { filedAt, filingReference: reference }), "Period marked as filed")}>Mark as filed externally</Button>
      </div>
    </div>}
    {refusal.message && <p role="alert" className="field-error mt-3">{refusal.message}</p>}
    {dialog}
  </section>;
}

const NO_ADJUSTMENT = { reportBucket: "output_vat_adjustment", amount: "0.00", vatAmount: "0.00", reason: "", reference: "" };

export function VatAdjustmentForm({ businessId, periodId, disabled }: { businessId: string; periodId: string; disabled: boolean }) {
  const router = useRouter();
  const [values, setValues] = useState(NO_ADJUSTMENT);
  const refusal = useRefusal();
  const [pending, setPending] = useState(false);
  if (disabled) return null;
  const set = (patch: Partial<typeof NO_ADJUSTMENT>) => setValues((current) => ({ ...current, ...patch }));

  async function add() {
    setPending(true);
    refusal.clear();
    const result = await saveAnswer(addVatAdjustmentAction(businessId, periodId, values));
    setPending(false);
    if (result.error) return refusal.show(result);
    toast.success("Adjustment added");
    setValues(NO_ADJUSTMENT);
    router.refresh();
  }

  return <section className="rounded-lg border border-border bg-surface-raised p-4">
    <h2 className="font-semibold">Manual VAT adjustment</h2>
    <div className="mt-4 grid gap-3 md:grid-cols-5">
      <FormField label="Adjustment type" htmlFor="vat-adjustment-type" required><Select id="vat-adjustment-type" ariaLabel="Adjustment type" value={values.reportBucket} onValueChange={(value) => set({ reportBucket: value })} options={ADJUSTMENT_TYPE_OPTIONS} /></FormField>
      <FormField label="Net amount" htmlFor="vat-adjustment-net" required error={refusal.of("amount")}><Input id="vat-adjustment-net" value={values.amount} onChange={(event) => set({ amount: event.target.value })} type="number" inputMode="text" /></FormField>
      <FormField label="VAT amount" htmlFor="vat-adjustment-vat" required error={refusal.of("vatAmount")}><Input id="vat-adjustment-vat" value={values.vatAmount} onChange={(event) => set({ vatAmount: event.target.value })} type="number" inputMode="text" /></FormField>
      <FormField label="Reason" htmlFor="vat-adjustment-reason" required error={refusal.of("reason")}><Input id="vat-adjustment-reason" value={values.reason} onChange={(event) => set({ reason: event.target.value })} /></FormField>
      <FormField label="Reference" htmlFor="vat-adjustment-reference" error={refusal.of("reference")}><Input id="vat-adjustment-reference" value={values.reference} onChange={(event) => set({ reference: event.target.value })} /></FormField>
    </div>
    {refusal.message && <p role="alert" className="field-error mt-3">{refusal.message}</p>}
    <div className="mt-3 flex justify-end"><Button press type="button" variant="secondary" disabled={pending} onClick={add}>Add adjustment</Button></div>
  </section>;
}
