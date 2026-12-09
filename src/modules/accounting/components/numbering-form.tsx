"use client";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { toast } from "@/lib/toast";
import { useActionPermission } from "@/components/permissions-provider";
import { Input } from "@/components/ui/input";
import { InfoTip } from "@/components/ui/info-tip";
import { SaveBar } from "@/components/ui/save-bar";
import { SettingsTabs } from "@/components/settings-tabs";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { updateInvoiceNumberingAction } from "../actions";
import type { InvoiceNumberingInput } from "../numbering-input";

export function NumberingForm({ businessId, initial }: { businessId: string; initial: InvoiceNumberingInput }) {
  const canEdit = useActionPermission("edit");
  const [saved, setSaved] = useState(initial);
  const [values, setValues] = useState(initial);
  const dirty = JSON.stringify(values) !== JSON.stringify(saved);
  useUnsavedChanges(dirty);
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
    setSaved(values);
    toast.success("Document numbering updated.");
  }

  const groups = [
    {
      title: "Sales",
      tab: "sales",
      description: "Document sequences for receivables, quotes, and customer orders.",
      items: [
        {
          label: "Sales invoices (issued at posting)",
          prefixKey: "prefix",
          nextKey: "nextNumber",
          paddingKey: "padding",
        },
        {
          label: "Sales invoice drafts",
          prefixKey: "invoiceDraftPrefix",
          nextKey: "invoiceDraftNextNumber",
          paddingKey: "invoiceDraftPadding",
        },
        {
          label: "Sales credit notes (issued at posting)",
          prefixKey: "creditNotePrefix",
          nextKey: "creditNoteNextNumber",
          paddingKey: "creditNotePadding",
        },
        {
          label: "Sales credit note drafts",
          prefixKey: "creditNoteDraftPrefix",
          nextKey: "creditNoteDraftNextNumber",
          paddingKey: "creditNoteDraftPadding",
        },
        {
          label: "Sales quotes (numbered when issued)",
          prefixKey: "salesQuotePrefix",
          nextKey: "salesQuoteNextNumber",
          paddingKey: "salesQuotePadding",
        },
        {
          label: "Sales quote drafts",
          prefixKey: "salesQuoteDraftPrefix",
          nextKey: "salesQuoteDraftNextNumber",
          paddingKey: "salesQuoteDraftPadding",
        },
        {
          label: "Sales orders (numbered when issued)",
          prefixKey: "salesOrderPrefix",
          nextKey: "salesOrderNextNumber",
          paddingKey: "salesOrderPadding",
        },
        {
          label: "Sales order drafts",
          prefixKey: "salesOrderDraftPrefix",
          nextKey: "salesOrderDraftNextNumber",
          paddingKey: "salesOrderDraftPadding",
        },
        {
          label: "Customer receipts (issued at posting)",
          prefixKey: "receiptPrefix",
          nextKey: "receiptNextNumber",
          paddingKey: "receiptPadding",
        },
        {
          label: "Customer receipt drafts",
          prefixKey: "receiptDraftPrefix",
          nextKey: "receiptDraftNextNumber",
          paddingKey: "receiptDraftPadding",
        },
      ],
    },
    {
      title: "Purchases",
      tab: "purchases",
      description: "Document sequences for payables, purchase quotes, and purchase orders.",
      items: [
        {
          label: "Purchase invoices (issued at posting)",
          prefixKey: "purchaseInvoicePrefix",
          nextKey: "purchaseInvoiceNextNumber",
          paddingKey: "purchaseInvoicePadding",
        },
        {
          label: "Purchase invoice drafts",
          prefixKey: "purchaseInvoiceDraftPrefix",
          nextKey: "purchaseInvoiceDraftNextNumber",
          paddingKey: "purchaseInvoiceDraftPadding",
        },
        {
          label: "Supplier debit notes (issued at posting)",
          prefixKey: "debitNotePrefix",
          nextKey: "debitNoteNextNumber",
          paddingKey: "debitNotePadding",
        },
        {
          label: "Supplier debit note drafts",
          prefixKey: "debitNoteDraftPrefix",
          nextKey: "debitNoteDraftNextNumber",
          paddingKey: "debitNoteDraftPadding",
        },
        {
          label: "Purchase orders (numbered when issued)",
          prefixKey: "purchaseOrderPrefix",
          nextKey: "purchaseOrderNextNumber",
          paddingKey: "purchaseOrderPadding",
        },
        {
          label: "Purchase order drafts",
          prefixKey: "purchaseOrderDraftPrefix",
          nextKey: "purchaseOrderDraftNextNumber",
          paddingKey: "purchaseOrderDraftPadding",
        },
        {
          label: "Purchase quotes (numbered when issued)",
          prefixKey: "purchaseQuotePrefix",
          nextKey: "purchaseQuoteNextNumber",
          paddingKey: "purchaseQuotePadding",
        },
        {
          label: "Purchase quote drafts",
          prefixKey: "purchaseQuoteDraftPrefix",
          nextKey: "purchaseQuoteDraftNextNumber",
          paddingKey: "purchaseQuoteDraftPadding",
        },
        {
          label: "Supplier payments (issued at posting)",
          prefixKey: "supplierPaymentPrefix",
          nextKey: "supplierPaymentNextNumber",
          paddingKey: "supplierPaymentPadding",
        },
        {
          label: "Supplier payment drafts",
          prefixKey: "supplierPaymentDraftPrefix",
          nextKey: "supplierPaymentDraftNextNumber",
          paddingKey: "supplierPaymentDraftPadding",
        },
      ],
    },
    {
      title: "Inventory & projects",
      tab: "inventory",
      description: "Document sequences for inventory logistics, adjustments, and jobs.",
      items: [
        {
          label: "Delivery notes",
          prefixKey: "deliveryNotePrefix",
          nextKey: "deliveryNoteNextNumber",
          paddingKey: "deliveryNotePadding",
        },
        {
          label: "Goods receipts",
          prefixKey: "goodsReceiptPrefix",
          nextKey: "goodsReceiptNextNumber",
          paddingKey: "goodsReceiptPadding",
        },
        {
          label: "Stock adjustments",
          prefixKey: "stockAdjustmentPrefix",
          nextKey: "stockAdjustmentNextNumber",
          paddingKey: "stockAdjustmentPadding",
        },
        { label: "Projects", prefixKey: "projectPrefix", nextKey: "projectNextNumber", paddingKey: "projectPadding" },
      ],
    },
    {
      title: "Banking & journals",
      tab: "banking",
      description: "Sequences for bank movements and general journal postings.",
      items: [
        {
          label: "Bank transactions",
          prefixKey: "bankTransactionPrefix",
          nextKey: "bankTransactionNextNumber",
          paddingKey: "bankTransactionPadding",
        },
        {
          label: "Bank transfers",
          prefixKey: "bankTransferPrefix",
          nextKey: "bankTransferNextNumber",
          paddingKey: "bankTransferPadding",
        },
        {
          label: "Post-dated cheques (PDC)",
          prefixKey: "pdcPrefix",
          nextKey: "pdcNextNumber",
          paddingKey: "pdcPadding",
        },
        {
          label: "Journal entries",
          prefixKey: "journalPrefix",
          nextKey: "journalNextNumber",
          paddingKey: "journalPadding",
        },
      ],
    },
  ] as const;

  const renderGroup = (group: (typeof groups)[number]) => (
    <section className="rounded-lg border border-border bg-surface-raised p-5 shadow-xs space-y-3">
      <p className="text-xs text-muted-foreground">{group.description}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="py-2 pr-4 font-semibold">Document sequence</th>
              <th className="py-2 px-3 font-semibold w-40">Prefix</th>
              <th className="py-2 px-3 font-semibold w-28">Next number</th>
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
                  <td className="py-2 pr-4 font-medium text-foreground">{sequence.label}</td>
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
                    {errors[sequence.prefixKey] && (
                      <p className="field-error text-[11px] mt-1">{errors[sequence.prefixKey][0]}</p>
                    )}
                  </td>
                  <td className="py-2 px-3 align-top">
                    <Input
                      id={sequence.nextKey}
                      aria-label={`${sequence.label} next number`}
                      type="number"
                      min="1"
                      value={next}
                      disabled={!canEdit}
                      onChange={(e) => setValues((c) => ({ ...c, [sequence.nextKey]: Number(e.target.value) }))}
                      aria-invalid={!!errors[sequence.nextKey]}
                      className="h-8 font-mono text-xs"
                    />
                    {errors[sequence.nextKey] && (
                      <p className="field-error text-[11px] mt-1">{errors[sequence.nextKey][0]}</p>
                    )}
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
  );
  const groupHasError = (group: (typeof groups)[number]) =>
    group.items.some((item) => errors[item.prefixKey] || errors[item.nextKey] || errors[item.paddingKey]);

  return (
    <div className="max-w-4xl space-y-5">
      <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
        Numbers are given out automatically when documents are created.
        <InfoTip label="How document numbers work">
          Documents that post to the ledger (invoices, credit and debit notes, receipts, supplier payments) get a draft
          reference first; their real number is given when they are posted, so deleted drafts leave no gaps. Their next
          number can&apos;t be set at or below a number already issued. Changing a next number never changes existing
          documents.
        </InfoTip>
      </p>

      <SettingsTabs
        ariaLabel="Numbering groups"
        tabs={groups.map((group) => ({
          value: group.tab,
          label: (
            <>
              {group.title}
              {groupHasError(group) ? (
                <span className="size-1.5 rounded-full bg-danger" aria-label="Has errors" />
              ) : null}
            </>
          ),
          content: renderGroup(group),
        }))}
      />

      {serverError && <FormError message={serverError} />}

      {canEdit ? (
        <SaveBar
          dirty={dirty}
          saving={pending}
          onSave={save}
          onDiscard={() => {
            setValues(saved);
            setErrors({});
          }}
          saveLabel="Save all numbering sequences"
        />
      ) : null}
    </div>
  );
}
