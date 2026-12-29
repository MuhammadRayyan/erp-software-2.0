"use client";

import { deletePostedDocumentAction } from "@/modules/history/actions";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import Link from "@/components/ui/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightLeft, Banknote, LoaderCircle } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { FormError } from "@/components/form-error";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusBadge } from "@/components/status-badge";
import { DialogClose, DialogContent, DialogDescription, DialogRoot, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";
import { formatDate, formatMoney, getBusinessDateIso } from "@/core/format";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { applyPartyCreditAction, removeCreditAllocationAction } from "./party-credit-actions";
import { createRefundAction } from "./refund-actions";
import { saveAnswer } from "@/lib/action-result";

type Side = "customer" | "supplier";
type Kind = "payment" | "note";

export type OpenCreditDocument = { id: string; number: string; date: string; openMinor: number };

export type PartyCreditPanelProps = {
  businessId: string;
  side: Side;
  kind: Kind;
  sourceId: string;
  sourceNumber: string;
  sourceDate: string;
  currencyCode: string;
  minorUnit: number;
  unallocatedMinor: number;
  today: string;
  openDocuments: OpenCreditDocument[];
  bankAccounts: Array<{ id: string; name: string }>;
  /** Where a refund starts: the account the money came into. */
  startAccountId: string;
  applications: Array<{ allocationId: string; documentId: string; documentNumber: string; date: string; amountMinor: number; isSource: boolean }>;
  refunds: Array<{ id: string; refundNumber: string; date: string; amountMinor: number; documentStatus: string; reference: string | null; bankAccountName: string }>;
  removals: Array<{ id: string; documentId: string; documentNumber: string; amountMinor: number; removedAt: string }>;
};

const copy = {
  customer: {
    module: "sales" as const,
    documentLabel: "invoice",
    documentPath: "sales/invoices",
    refundPath: "sales/refunds",
    refundDescription: "Pays the credit back to the customer.",
    refundBank: "Paid from",
  },
  supplier: {
    module: "purchases" as const,
    documentLabel: "purchase invoice",
    documentPath: "purchases/invoices",
    refundPath: "purchases/refunds",
    refundDescription: "The supplier pays the credit back.",
    refundBank: "Paid into",
  },
};

/**
 * Where a credit source's value went: the documents it settles, refunds and
 * removed applications, with Apply / Refund for what is still unallocated.
 * Used on receipts, supplier payments, credit notes and debit notes.
 */
export function PartyCreditPanel(props: PartyCreditPanelProps) {
  const { businessId, side, kind, currencyCode, minorUnit, unallocatedMinor } = props;
  const text = copy[side];
  const router = useRouter();
  const canPost = useActionPermission("post", text.module);
  const canRefund = useCanRefund(text.module);
  const canVoid = useActionPermission("delete", text.module);
  const [pending, startTransition] = useTransition();
  const [voidTarget, setVoidTarget] = useState<{ id: string; refundNumber: string } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<{ allocationId: string; documentNumber: string; amountMinor: number } | null>(null);
  const [confirmError, setConfirmError] = useState("");
  const money = (amountMinor: number) => formatMoney(amountMinor, currencyCode, minorUnit);
  const title = kind === "payment" ? DOCUMENT_WORDS.usedFor : side === "customer" ? "Customer credit" : "Supplier credit";
  const hasRows = props.applications.length > 0 || props.refunds.length > 0 || props.removals.length > 0;

  if (kind === "note" && unallocatedMinor <= 0 && props.refunds.length === 0 && props.removals.length === 0 && !props.applications.some((row) => !row.isSource)) return null;

  return (
    <section aria-label={title} className="mb-5 rounded-lg border border-border bg-surface-raised p-4 text-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="font-semibold">{title}</h2>
          {unallocatedMinor > 0 && (
            <p className="mt-0.5 text-muted-foreground">Unallocated <span className="money font-semibold text-foreground">{money(unallocatedMinor)}</span></p>
          )}
        </div>
        {unallocatedMinor > 0 && (canPost || canRefund) && (
          <div className="flex flex-wrap gap-2">
            {canPost && <ApplyCreditDialog {...props} />}
            {canRefund && <RefundDialog {...props} />}
          </div>
        )}
      </div>
      {hasRows && (
        <div className="mt-4 overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>{kind === "payment" ? "Document" : DOCUMENT_WORDS.usedFor}</th><th>Date</th><th className="text-right!">Amount</th><th /></tr></thead>
            <tbody>
              {props.applications.map((row) => (
                <tr key={`a-${row.allocationId}`}>
                  <td>
                    {row.isSource ? "Settles source " : kind === "payment" ? "" : "Applied to "}
                    <Link className="tabular text-primary hover:underline" href={`/b/${businessId}/${text.documentPath}/${row.documentId}`}>{row.documentNumber}</Link>
                  </td>
                  <td>{formatDate(row.date)}</td>
                  <td className="money text-right">{money(row.amountMinor)}</td>
                  <td className="text-right">
                    {!row.isSource && canPost && (
                      <Button press type="button" size="sm" variant="ghost" disabled={pending}
                        onClick={() => { setConfirmError(""); setRemoveTarget({ allocationId: row.allocationId, documentNumber: row.documentNumber, amountMinor: row.amountMinor }); }}>
                        Remove
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {props.refunds.map((row) => (
                <tr key={`r-${row.id}`}>
                  <td>
                    Refund <Link className="tabular text-primary hover:underline" href={`/b/${businessId}/${text.refundPath}/${row.id}`}>{row.refundNumber}</Link> · {row.bankAccountName}
                    {row.reference ? <span className="text-muted-foreground"> · {row.reference}</span> : null}
                    {row.documentStatus !== "posted" ? <span className="ml-2"><StatusBadge status={row.documentStatus} /></span> : null}
                  </td>
                  <td>{formatDate(row.date)}</td>
                  <td className="money text-right">{money(row.amountMinor)}</td>
                  <td className="text-right">
                    {row.documentStatus === "posted" && canVoid && (
                      <Button press type="button" size="sm" variant="ghost" disabled={pending}
                        onClick={() => { setConfirmError(""); setVoidTarget({ id: row.id, refundNumber: row.refundNumber }); }}>
                        Delete
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {props.removals.map((row) => (
                <tr key={`x-${row.id}`} className="text-muted-foreground">
                  <td>
                    Removed from <Link className="tabular hover:underline" href={`/b/${businessId}/${text.documentPath}/${row.documentId}`}>{row.documentNumber}</Link>
                  </td>
                  <td>{formatDate(getBusinessDateIso(row.removedAt))}</td>
                  <td className="money text-right line-through">{money(row.amountMinor)}</td>
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog
        open={voidTarget !== null}
        onOpenChange={(next) => { if (!next) setVoidTarget(null); }}
        title={`Delete refund ${voidTarget?.refundNumber ?? ""}?`}
        description="The amount goes back to the unused credit. Its history keeps a copy."
        confirmLabel="Delete refund"
        tone="danger"
        record={voidTarget?.id}
        pending={pending}
        error={confirmError}
        onConfirm={() => {
          const target = voidTarget;
          if (!target) return;
          startTransition(async () => {
            const result = await saveAnswer(deletePostedDocumentAction(businessId, side === "customer" ? "customer_refund" : "supplier_refund", target.id));
            if (result.error) {
              setConfirmError(result.error);
              return;
            }
            setVoidTarget(null);
            toast.success("Refund deleted");
            router.refresh();
          });
        }}
      />
      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(next) => { if (!next) setRemoveTarget(null); }}
        title={`Remove from ${removeTarget?.documentNumber ?? ""}?`}
        description={removeTarget ? `${removeTarget.documentNumber} opens again by ${money(removeTarget.amountMinor)} and the amount returns to the unallocated credit.` : undefined}
        confirmLabel="Remove"
        tone="danger"
        pending={pending}
        error={confirmError}
        onConfirm={() => {
          const target = removeTarget;
          if (!target) return;
          startTransition(async () => {
            const result = await saveAnswer(removeCreditAllocationAction(businessId, side, kind, target.allocationId));
            if (result.error) {
              setConfirmError(result.error);
              return;
            }
            setRemoveTarget(null);
            toast.success("Taken off");
            router.refresh();
          });
        }}
      />
    </section>
  );
}

export function ApplyCreditDialog({ businessId, side, kind, sourceId, sourceNumber, currencyCode, minorUnit, unallocatedMinor, openDocuments }: Pick<PartyCreditPanelProps, "businessId" | "side" | "kind" | "sourceId" | "sourceNumber" | "currencyCode" | "minorUnit" | "unallocatedMinor" | "openDocuments">) {
  const text = copy[side];
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [documentId, setDocumentId] = useState(openDocuments[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const selected = openDocuments.find((row) => row.id === documentId) ?? openDocuments[0];
  const maxMinor = selected ? Math.min(selected.openMinor, unallocatedMinor) : 0;

  function reset(nextId: string) {
    const target = openDocuments.find((row) => row.id === nextId) ?? openDocuments[0];
    setDocumentId(target?.id ?? "");
    setAmount(target ? minorToCurrencyInput(Math.min(target.openMinor, unallocatedMinor), minorUnit) : "");
  }

  // Nothing it could go to.
  if (!openDocuments.length) return null;
  return (
    <DialogRoot open={open} onOpenChange={(next) => { setOpen(next); if (next) { setError(""); reset(documentId); } }}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="secondary">
          <ArrowRightLeft className="size-4" /> Apply
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogTitle>Apply {sourceNumber}</DialogTitle>
        <DialogDescription>Settle an open {text.documentLabel} of the same {side}.</DialogDescription>
        <form
          className="mt-4 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            setError("");
            startTransition(async () => {
              const result = await saveAnswer(applyPartyCreditAction(businessId, side, { sourceKind: kind, sourceId, documentId: selected?.id ?? "", amount }));
              if (result.error) {
                setError(result.error);
                return;
              }
              setOpen(false);
              toast.success("Credit applied");
              router.refresh();
            });
          }}
        >
          {error && <FormError message={error} />}
          <div className="space-y-1.5">
            <Label htmlFor={`creditDocument-${sourceId}`} required>Open {text.documentLabel}</Label>
            <Select searchable
              id={`creditDocument-${sourceId}`}
              ariaLabel={`Open ${text.documentLabel}`}
              value={selected?.id ?? ""}
              onValueChange={reset}
              options={openDocuments.map((row) => ({ value: row.id, label: `${row.number} (${formatDate(row.date)}) · Open ${formatMoney(row.openMinor, currencyCode, minorUnit)}` }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`creditAmount-${sourceId}`} required>Amount ({currencyCode}) · max {formatMoney(maxMinor, currencyCode, minorUnit)}</Label>
            <Input id={`creditAmount-${sourceId}`} type="number" className="money text-right" value={amount} onChange={(event) => setAmount(event.target.value)} required />
          </div>
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button press type="button" variant="ghost">Cancel</Button></DialogClose>
            <Button type="submit" disabled={pending || !selected}>{pending && <LoaderCircle className="size-4 animate-spin" />} Apply credit</Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}

/** A refund is posted as it is saved, or sent for approval by whoever needs one. */
export function useCanRefund(module: "sales" | "purchases") {
  const { requiresApproval } = useApprovalPolicy();
  const canPost = useActionPermission("post", module);
  return useActionPermission("create", module) && (canPost || requiresApproval);
}

export function RefundDialog({ businessId, side, kind, sourceId, sourceNumber, sourceDate, currencyCode, minorUnit, unallocatedMinor, bankAccounts, startAccountId, today }: Pick<PartyCreditPanelProps, "businessId" | "side" | "kind" | "sourceId" | "sourceNumber" | "sourceDate" | "currencyCode" | "minorUnit" | "unallocatedMinor" | "bankAccounts" | "startAccountId" | "today">) {
  const text = copy[side];
  const router = useRouter();
  const { requiresApproval } = useApprovalPolicy();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const [form, setForm] = useState({
    date: today < sourceDate ? sourceDate : today,
    bankAccountId: startAccountId,
    amount: minorToCurrencyInput(unallocatedMinor, minorUnit),
    reference: "",
  });
  const update = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));
  const id = (name: string) => `${name}-${sourceId}`;

  return (
    <DialogRoot open={open} onOpenChange={(next) => { setOpen(next); if (next) { setError(""); setForm((current) => ({ ...current, amount: minorToCurrencyInput(unallocatedMinor, minorUnit) })); } }}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" disabled={bankAccounts.length === 0}>
          <Banknote className="size-4" /> Refund
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogTitle>Refund {sourceNumber}</DialogTitle>
        <DialogDescription>{text.refundDescription}</DialogDescription>
        <form
          className="mt-4 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            setError("");
            startTransition(async () => {
              const result = await saveAnswer(createRefundAction(businessId, side, {
                currencyCode,
                lines: [{ sourceKind: kind, sourceId, amount: form.amount }],
                date: form.date,
                bankAccountId: form.bankAccountId,
                reference: form.reference,
              }, "stay"));
              if (result.error || !result.saved) {
                setError(result.error ?? "The refund could not be saved.");
                return;
              }
              setOpen(false);
              toast.success(result.saved.documentStatus === "pending_approval" ? "Refund submitted for approval" : "Refund posted");
              router.refresh();
            });
          }}
        >
          {error && <FormError message={error} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={id("refundDate")} required>Date</Label>
              <Input id={id("refundDate")} type="date" value={form.date} min={sourceDate} onChange={update("date")} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id("refundBank")} required>{text.refundBank}</Label>
              <Select searchable
                id={id("refundBank")}
                ariaLabel={text.refundBank}
                value={form.bankAccountId}
                onValueChange={(value) => setForm((current) => ({ ...current, bankAccountId: value }))}
                options={bankAccounts.map((account) => ({ value: account.id, label: account.name }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id("refundAmount")} required>Amount ({currencyCode}) · max {formatMoney(unallocatedMinor, currencyCode, minorUnit)}</Label>
              <Input id={id("refundAmount")} type="number" className="money text-right" value={form.amount} onChange={update("amount")} required />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={id("refundReference")}>Reference</Label>
              <Input id={id("refundReference")} maxLength={100} value={form.reference} onChange={update("reference")} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button press type="button" variant="ghost">Cancel</Button></DialogClose>
            <Button type="submit" disabled={pending}>{pending && <LoaderCircle className="size-4 animate-spin" />} {requiresApproval ? "Submit for approval" : "Post refund"}</Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
