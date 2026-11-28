"use client";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useActionPermission } from "@/components/permissions-provider";
import { Input } from "@/components/ui/input";
import { updateInvoiceNumberingAction } from "../actions";
import type { InvoiceNumberingInput } from "../numbering-input";

export function NumberingForm({ businessId, initial }: { businessId: string; initial: InvoiceNumberingInput }) {
  const canEdit = useActionPermission("edit");
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);

  async function save() {
    setPending(true);
    setServerError("");
    const result = await updateInvoiceNumberingAction(businessId, values);
    setPending(false);
    setErrors(result.fieldErrors ?? {});
    if (result.error) return setServerError(result.error);
    toast.success("Document numbering updated.");
  }

  const groups = [
    {
      title: "Sales & Customers",
      description: "Document sequences for receivables, quotes, and customer orders.",
      items: [
        { label: "Sales Invoices (issued at posting)", prefixKey: "prefix", nextKey: "nextNumber", paddingKey: "padding" },
        { label: "Sales Invoice drafts", prefixKey: "invoiceDraftPrefix", nextKey: "invoiceDraftNextNumber", paddingKey: "invoiceDraftPadding" },
        { label: "Sales Credit Notes (issued at posting)", prefixKey: "creditNotePrefix", nextKey: "creditNoteNextNumber", paddingKey: "creditNotePadding" },
        { label: "Sales Credit Note drafts", prefixKey: "creditNoteDraftPrefix", nextKey: "creditNoteDraftNextNumber", paddingKey: "creditNoteDraftPadding" },
        { label: "Sales Quotes", prefixKey: "salesQuotePrefix", nextKey: "salesQuoteNextNumber", paddingKey: "salesQuotePadding" },
        { label: "Sales Orders", prefixKey: "salesOrderPrefix", nextKey: "salesOrderNextNumber", paddingKey: "salesOrderPadding" },
        { label: "Customer Receipts (issued at posting)", prefixKey: "receiptPrefix", nextKey: "receiptNextNumber", paddingKey: "receiptPadding" },
        { label: "Customer Receipt drafts", prefixKey: "receiptDraftPrefix", nextKey: "receiptDraftNextNumber", paddingKey: "receiptDraftPadding" },
      ],
    },
    {
      title: "Purchases & Suppliers",
      description: "Document sequences for payables, purchase quotes, and purchase orders.",
      items: [
        { label: "Purchase Invoices (issued at posting)", prefixKey: "purchaseInvoicePrefix", nextKey: "purchaseInvoiceNextNumber", paddingKey: "purchaseInvoicePadding" },
        { label: "Purchase Invoice drafts", prefixKey: "purchaseInvoiceDraftPrefix", nextKey: "purchaseInvoiceDraftNextNumber", paddingKey: "purchaseInvoiceDraftPadding" },
        { label: "Supplier Debit Notes (issued at posting)", prefixKey: "debitNotePrefix", nextKey: "debitNoteNextNumber", paddingKey: "debitNotePadding" },
        { label: "Supplier Debit Note drafts", prefixKey: "debitNoteDraftPrefix", nextKey: "debitNoteDraftNextNumber", paddingKey: "debitNoteDraftPadding" },
        { label: "Purchase Orders", prefixKey: "purchaseOrderPrefix", nextKey: "purchaseOrderNextNumber", paddingKey: "purchaseOrderPadding" },
        { label: "Purchase Quotes", prefixKey: "purchaseQuotePrefix", nextKey: "purchaseQuoteNextNumber", paddingKey: "purchaseQuotePadding" },
        { label: "Supplier Payments (issued at posting)", prefixKey: "supplierPaymentPrefix", nextKey: "supplierPaymentNextNumber", paddingKey: "supplierPaymentPadding" },
        { label: "Supplier Payment drafts", prefixKey: "supplierPaymentDraftPrefix", nextKey: "supplierPaymentDraftNextNumber", paddingKey: "supplierPaymentDraftPadding" },
      ],
    },
    {
      title: "Inventory & Projects",
      description: "Document sequences for inventory logistics, adjustments, and jobs.",
      items: [
        { label: "Delivery Notes", prefixKey: "deliveryNotePrefix", nextKey: "deliveryNoteNextNumber", paddingKey: "deliveryNotePadding" },
        { label: "Goods Receipts", prefixKey: "goodsReceiptPrefix", nextKey: "goodsReceiptNextNumber", paddingKey: "goodsReceiptPadding" },
        { label: "Stock Adjustments", prefixKey: "stockAdjustmentPrefix", nextKey: "stockAdjustmentNextNumber", paddingKey: "stockAdjustmentPadding" },
        { label: "Projects", prefixKey: "projectPrefix", nextKey: "projectNextNumber", paddingKey: "projectPadding" },
      ],
    },
    {
      title: "Banking & Financial Entries",
      description: "Sequences for bank movements and general journal postings.",
      items: [
        { label: "Bank Transactions", prefixKey: "bankTransactionPrefix", nextKey: "bankTransactionNextNumber", paddingKey: "bankTransactionPadding" },
        { label: "Bank Transfers", prefixKey: "bankTransferPrefix", nextKey: "bankTransferNextNumber", paddingKey: "bankTransferPadding" },
        { label: "Post-Dated Cheques (PDC)", prefixKey: "pdcPrefix", nextKey: "pdcNextNumber", paddingKey: "pdcPadding" },
        { label: "Journal Entries", prefixKey: "journalPrefix", nextKey: "journalNextNumber", paddingKey: "journalPadding" },
      ],
    },
  ] as const;

  return (
    <div className="max-w-4xl space-y-8">
      <div className="rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">
        Sequence prefixes and next numbers are allocated atomically by the server on document creation. Documents that post to the ledger (sales and purchase invoices, credit and debit notes, receipts, supplier payments) are different: drafts and documents awaiting approval get a draft reference, and the real number is allocated when the document is posted, so deleted drafts leave no gaps. Their next number cannot be set at or below a number already issued. Adjusting a next number does not alter existing records.
      </div>

      {groups.map((group) => (
        <section key={group.title} className="rounded-lg border border-border bg-surface-raised p-5 shadow-xs space-y-3">
          <div className="border-b border-border pb-3">
            <h2 className="text-base font-semibold text-foreground">{group.title}</h2>
            <p className="text-xs text-muted-foreground">{group.description}</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="py-2 pr-4 font-semibold">Document Sequence</th>
                  <th className="py-2 px-3 font-semibold w-40">Prefix</th>
                  <th className="py-2 px-3 font-semibold w-28">Next Number</th>
                  <th className="py-2 px-3 font-semibold w-24">Padding</th>
                  <th className="py-2 pl-3 font-semibold w-36">Preview</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {group.items.map((sequence) => {
                  const prefix = String(values[sequence.prefixKey as keyof typeof values] ?? "");
                  const next = Number(values[sequence.nextKey as keyof typeof values] ?? 1);
                  const pKey = sequence.paddingKey as keyof InvoiceNumberingInput;
                  const padValue = pKey && values[pKey] != null ? Number(values[pKey]) : 4;
                  const sample = `${prefix}${String(next).padStart(Math.max(1, padValue), "0")}`;

                  return (
                    <tr key={sequence.label} className="hover:bg-surface-muted/30">
                      <td className="py-2 pr-4 font-medium text-foreground">
                        {sequence.label}
                      </td>
                      <td className="py-2 px-3 align-top">
                        <Input
                          id={sequence.prefixKey}
                          aria-label={`${sequence.label} Prefix`}
                          value={prefix}
                          disabled={!canEdit}
                          onChange={(e) => setValues((c) => ({ ...c, [sequence.prefixKey]: e.target.value }))}
                          aria-invalid={!!errors[sequence.prefixKey]}
                          className="h-8 font-mono text-xs"
                        />
                        {errors[sequence.prefixKey] && <p className="field-error text-[11px] mt-1">{errors[sequence.prefixKey][0]}</p>}
                      </td>
                      <td className="py-2 px-3 align-top">
                        <Input
                          id={sequence.nextKey}
                          aria-label={`${sequence.label} Next Number`}
                          type="number"
                          min="1"
                          value={next}
                          disabled={!canEdit}
                          onChange={(e) => setValues((c) => ({ ...c, [sequence.nextKey]: Number(e.target.value) }))}
                          aria-invalid={!!errors[sequence.nextKey]}
                          className="h-8 font-mono text-xs"
                        />
                        {errors[sequence.nextKey] && <p className="field-error text-[11px] mt-1">{errors[sequence.nextKey][0]}</p>}
                      </td>
                      <td className="py-2 px-3 align-top">
                        <Input
                          id={pKey}
                          aria-label={`${sequence.label} Digits (Padding)`}
                          type="number"
                          min="1"
                          max="10"
                          value={padValue}
                          disabled={!canEdit}
                          onChange={(e) => setValues((c) => ({ ...c, [pKey]: Number(e.target.value) }))}
                          aria-invalid={!!errors[pKey]}
                          className="h-8 font-mono text-xs"
                        />
                        {errors[pKey] && <p className="field-error text-[11px] mt-1">{errors[pKey][0]}</p>}
                      </td>
                      <td className="py-2 pl-3 align-top">
                        <div className="flex h-8 items-center px-2.5 rounded-md border border-border bg-surface-muted/60 font-mono text-xs font-medium text-foreground truncate">
                          {sample}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      {serverError && <FormError message={serverError} />}

      <div className="sticky bottom-4 z-10 flex items-center justify-between rounded-lg border border-border bg-surface/95 p-3 shadow-md backdrop-blur-sm">
        <p className="text-xs text-muted-foreground">Make sure prefixes end with a separator like &ldquo;-&rdquo; if desired.</p>
        <Button permission="edit" onClick={save} disabled={pending}>
          {pending && <LoaderCircle className="size-4 animate-spin mr-1.5" />}
          Save all numbering sequences
        </Button>
      </div>
    </div>
  );
}
