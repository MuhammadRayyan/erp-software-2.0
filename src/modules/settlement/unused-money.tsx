"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightLeft, Banknote, LoaderCircle } from "lucide-react";
import { FormError } from "@/components/form-error";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import Link from "@/components/ui/link";
import { Select } from "@/components/ui/select";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import type { DocumentLink } from "@/lib/document-links";
import { toast } from "@/lib/toast";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { getUnusedMoneyOptionsAction, refundUnusedMoneyAction } from "./party-credit-actions";
import type { UnusedMoneyOf, UnusedMoneyOptions } from "./party-credit-service";
import { PayBackFields, type PayBack } from "./pay-back-fields";
import { useApplyCredit } from "./use-apply-credit";

type Side = "customer" | "supplier";
const moduleOf = (side: Side) => (side === "customer" ? "sales" as const : "purchases" as const);
/** Named beside the amount; what more there is stands on the statement. */
const NAMED = 3;

type LineProps = {
  businessId: string;
  side: Side;
  /** Whose money, in which currency, and of which receipt or note on its own page. */
  of: UnusedMoneyOf;
  minorUnit: number;
  unusedMinor: number;
  /** There is an open invoice it could go to. */
  canUse: boolean;
};

/**
 * Money of a customer or supplier that settles nothing yet: one line with two
 * buttons, the same on a receipt, a payment, a note and on the page of the
 * customer or supplier, there with where it comes from. Nothing when nothing
 * is unused.
 */
export function UnusedMoney({ from = [], children, ...line }: LineProps & { from?: readonly DocumentLink[]; children?: ReactNode }) {
  const { businessId, side, of, minorUnit, unusedMinor, canUse } = line;
  const canPost = useActionPermission("post", moduleOf(side));
  const canRefund = useCanRefund(moduleOf(side));
  const [open, setOpen] = useState<"use" | "refund" | null>(null);
  if (unusedMinor <= 0) return null;
  return (
    <section aria-label={DOCUMENT_WORDS.unused} className="no-print mb-5 space-y-3 rounded-lg border border-border bg-surface-raised p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          <span className="money mr-1 text-base font-semibold">{formatMoney(unusedMinor, of.currencyCode, minorUnit)}</span> {DOCUMENT_WORDS.unused.toLowerCase()}
          {from.length > 0 && <> from {from.slice(0, NAMED).map(({ number, path }, index) => (
            <span key={path}>{index > 0 && (index === from.length - 1 ? " and " : ", ")}<Link href={`/b/${businessId}/${path}`} className="tabular font-medium text-primary hover:underline">{number}</Link></span>
          ))}{from.length > NAMED && ` and ${from.length - NAMED} more`}</>}
        </p>
        <div className="flex flex-wrap gap-2">
          {canPost && canUse && <Button type="button" size="sm" variant="secondary" onClick={() => setOpen("use")}><ArrowRightLeft className="size-4" /> {DOCUMENT_WORDS.useOnInvoice}</Button>}
          {canRefund && <Button type="button" size="sm" variant="secondary" onClick={() => setOpen("refund")}><Banknote className="size-4" /> Refund</Button>}
        </div>
      </div>
      {children}
      {open && <UnusedMoneyDialog {...line} job={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** A refund is posted as it is saved, or sent for approval by whoever needs one. */
export function useCanRefund(module: "sales" | "purchases") {
  const { requiresApproval } = useApprovalPolicy();
  const canPost = useActionPermission("post", module);
  return useActionPermission("create", module) && (canPost || requiresApproval);
}

function UnusedMoneyDialog({ job, onClose, ...line }: LineProps & { job: "use" | "refund"; onClose: () => void }) {
  const [loaded, setLoaded] = useState<{ options?: UnusedMoneyOptions; error?: string }>({});
  useEffect(() => {
    let current = true;
    void saveAnswer(getUnusedMoneyOptionsAction(line.businessId, line.side, line.of)).then((answer) => { if (current) setLoaded(answer); });
    return () => { current = false; };
    // Loaded once, when the window opens: the page behind it may refresh meanwhile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const Form = job === "use" ? UseForm : RefundForm;
  return (
    <DialogRoot open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg" aria-describedby={undefined}>
        <DialogTitle>{job === "use" ? DOCUMENT_WORDS.useOnInvoice : "Refund"}</DialogTitle>
        {loaded.error && <FormError message={loaded.error} />}
        {loaded.options ? <Form {...line} options={loaded.options} onClose={onClose} /> : !loaded.error && <LoaderCircle className="mx-auto my-6 size-5 animate-spin text-muted-foreground" aria-label="Loading" />}
      </DialogContent>
    </DialogRoot>
  );
}

type FormProps = LineProps & { options: UnusedMoneyOptions; onClose: () => void };

function Buttons({ pending, label }: { pending: boolean; label: string }) {
  return (
    <div className="flex justify-end gap-2">
      <DialogClose asChild><Button press type="button" variant="ghost">Cancel</Button></DialogClose>
      <Button type="submit" loading={pending}>{label}</Button>
    </div>
  );
}

function UseForm({ businessId, side, of, minorUnit, options, onClose }: FormProps) {
  const { documents, unusedMinor } = options;
  const atMost = (id: string) => minorToCurrencyInput(Math.min(documents.find((row) => row.id === id)?.openMinor ?? 0, unusedMinor), minorUnit);
  const [documentId, setDocumentId] = useState(documents[0]?.id ?? "");
  const [amount, setAmount] = useState(() => atMost(documentId));
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const apply = useApplyCredit(businessId, side);
  const label = side === "customer" ? "Invoice" : "Purchase invoice";
  return (
    <form className="mt-4 space-y-4" onSubmit={(event) => {
      event.preventDefault();
      setError("");
      startTransition(async () => {
        const refusal = await apply(documentId, { source: of.source, amount });
        if (refusal) setError(refusal);
        else onClose();
      });
    }}>
      {error && <FormError message={error} />}
      <FormField label={label} htmlFor="use-document" required>
        <Select searchable id="use-document" ariaLabel={label} value={documentId} onValueChange={(id) => { setDocumentId(id); setAmount(atMost(id)); }}
          options={documents.map((row) => ({ value: row.id, label: `${row.number} (${formatDate(row.date)}) · ${DOCUMENT_WORDS.balanceDue} ${formatMoney(row.openMinor, of.currencyCode, minorUnit)}` }))} />
      </FormField>
      <FormField label={`Amount (${of.currencyCode})`} htmlFor="use-amount" required>
        <Input id="use-amount" type="number" className="money text-right" value={amount} onChange={(event) => setAmount(event.target.value)} required />
      </FormField>
      <Buttons pending={pending} label="Use it" />
    </form>
  );
}

function RefundForm({ businessId, side, of, minorUnit, options, onClose }: FormProps) {
  const router = useRouter();
  const { requiresApproval } = useApprovalPolicy();
  const [payBack, setPayBack] = useState<PayBack>(() => {
    const today = getBusinessTodayIso();
    return { date: options.earliestDate > today ? options.earliestDate : today, bankAccountId: options.startAccountId };
  });
  const [amount, setAmount] = useState(() => minorToCurrencyInput(options.unusedMinor, minorUnit));
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  return (
    <form className="mt-4 space-y-4" onSubmit={(event) => {
      event.preventDefault();
      setError("");
      startTransition(async () => {
        const result = await saveAnswer(refundUnusedMoneyAction(businessId, side, of, { ...payBack, amount, reference }));
        if (result.error) return setError(result.error);
        onClose();
        toast.success(result.documentStatus === "pending_approval" ? "Refund submitted for approval" : "Refund posted");
        router.refresh();
      });
    }}>
      {error && <FormError message={error} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <PayBackFields side={side} id="refund" accounts={options.bankAccounts} value={payBack} onChange={setPayBack} />
        <FormField label={`Amount (${of.currencyCode})`} htmlFor="refund-amount" required>
          <Input id="refund-amount" type="number" className="money text-right" value={amount} onChange={(event) => setAmount(event.target.value)} required />
        </FormField>
        <FormField label="Reference" htmlFor="refund-reference">
          <Input id="refund-reference" maxLength={100} value={reference} onChange={(event) => setReference(event.target.value)} />
        </FormField>
      </div>
      <Buttons pending={pending} label={requiresApproval ? "Submit for approval" : "Refund"} />
    </form>
  );
}
