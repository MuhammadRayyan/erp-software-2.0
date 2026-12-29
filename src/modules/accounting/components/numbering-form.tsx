"use client";
import { CHANGES_SAVED } from "@/lib/saved-notice";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { toast } from "@/lib/toast";
import { useActionPermission } from "@/components/permissions-provider";
import { Input } from "@/components/ui/input";
import { InfoTip } from "@/components/ui/info-tip";
import { SaveBar } from "@/components/ui/save-bar";
import { SettingsTabs } from "@/components/settings-tabs";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useUnfinished } from "@/hooks/use-unfinished";
import { updateInvoiceNumberingAction } from "../actions";
import type { InvoiceNumberingInput } from "../numbering-input";
import { saveAnswer } from "@/lib/action-result";

/** A whole number as such; anything else as typed, for the check to refuse. */
const numberAsTyped = (text: string) => (/^\d+$/.test(text) ? Number(text) : text);

export function NumberingForm({ businessId, showStock, initial }: { businessId: string; /** The business keeps stock. */ showStock: boolean; initial: InvoiceNumberingInput }) {
  const canEdit = useActionPermission("edit");
  const [saved, setSaved] = useState(initial);
  const [values, setValues] = useState(initial);
  const dirty = JSON.stringify(values) !== JSON.stringify(saved);
  const unfinished = useUnfinished({ name: "numbering", dirty, values, restore: setValues });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);

  async function save() {
    setPending(true);
    setServerError("");
    const result = await saveAnswer(updateInvoiceNumberingAction(businessId, values));
    setPending(false);
    setErrors(result.fieldErrors ?? {});
    if (result.error) return setServerError(result.error);
    setSaved(values);
    toast.success(CHANGES_SAVED);
  }

  const groups = [
    {
      title: "Sales",
      tab: "sales",
      items: [
        {
          label: "Sales invoices",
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
          label: "Sales credit notes",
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
          label: "Sales quotes",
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
          label: "Sales orders",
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
          label: "Pro forma invoices",
          prefixKey: "salesProformaPrefix",
          nextKey: "salesProformaNextNumber",
          paddingKey: "salesProformaPadding",
        },
        {
          label: "Pro forma invoice drafts",
          prefixKey: "salesProformaDraftPrefix",
          nextKey: "salesProformaDraftNextNumber",
          paddingKey: "salesProformaDraftPadding",
        },
        {
          label: "Customer receipts",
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
        {
          label: "Customer refunds",
          prefixKey: "customerRefundPrefix",
          nextKey: "customerRefundNextNumber",
          paddingKey: "customerRefundPadding",
        },
      ],
    },
    {
      title: "Purchases",
      tab: "purchases",
      items: [
        {
          label: "Purchase invoices",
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
          label: "Supplier debit notes",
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
          label: "Purchase orders",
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
          label: "Supplier pro formas",
          prefixKey: "purchaseProformaPrefix",
          nextKey: "purchaseProformaNextNumber",
          paddingKey: "purchaseProformaPadding",
        },
        {
          label: "Supplier pro forma drafts",
          prefixKey: "purchaseProformaDraftPrefix",
          nextKey: "purchaseProformaDraftNextNumber",
          paddingKey: "purchaseProformaDraftPadding",
        },
        {
          label: "Purchase quotes",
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
          label: "Payments",
          prefixKey: "supplierPaymentPrefix",
          nextKey: "supplierPaymentNextNumber",
          paddingKey: "supplierPaymentPadding",
        },
        {
          label: "Payment drafts",
          prefixKey: "supplierPaymentDraftPrefix",
          nextKey: "supplierPaymentDraftNextNumber",
          paddingKey: "supplierPaymentDraftPadding",
        },
        {
          label: "Supplier refunds",
          prefixKey: "supplierRefundPrefix",
          nextKey: "supplierRefundNextNumber",
          paddingKey: "supplierRefundPadding",
        },
      ],
    },
    {
      title: showStock ? "Inventory & projects" : "Deliveries & projects",
      tab: "inventory",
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
        ...(showStock ? [{
          label: "Stock adjustments",
          prefixKey: "stockAdjustmentPrefix",
          nextKey: "stockAdjustmentNextNumber",
          paddingKey: "stockAdjustmentPadding",
        }] : []),
        { label: "Projects", prefixKey: "projectPrefix", nextKey: "projectNextNumber", paddingKey: "projectPadding" },
      ],
    },
    {
      title: "Banking & journals",
      tab: "banking",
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
          label: "Manual journal entries",
          prefixKey: "manualJournalPrefix",
          nextKey: "manualJournalNextNumber",
          paddingKey: "manualJournalPadding",
        },
        {
          label: "Journal entries",
          prefixKey: "journalPrefix",
          nextKey: "journalNextNumber",
          paddingKey: "journalPadding",
        },
      ],
    },
    {
      title: "HR & payroll",
      tab: "payroll",
      items: [
        { label: "Employee IDs", prefixKey: "employeePrefix", nextKey: "employeeNextNumber", paddingKey: "employeePadding" },
        { label: "Payslips", prefixKey: "payslipPrefix", nextKey: "payslipNextNumber", paddingKey: "payslipPadding" },
        { label: "Advances", prefixKey: "employeeAdvancePrefix", nextKey: "employeeAdvanceNextNumber", paddingKey: "employeeAdvancePadding" },
        { label: "Salary payments", prefixKey: "salaryPaymentPrefix", nextKey: "salaryPaymentNextNumber", paddingKey: "salaryPaymentPadding" },
      ],
    },
  ] as const;

  const renderGroup = (group: (typeof groups)[number]) => (
    <section className="rounded-lg border border-border bg-surface-raised p-5 shadow-xs space-y-3">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="py-2 pr-4 font-semibold">Document</th>
              <th className="py-2 px-3 font-semibold w-40">Prefix</th>
              <th className="py-2 px-3 font-semibold w-28">Next number</th>
              <th className="py-2 px-3 font-semibold w-24">Digits</th>
              <th className="py-2 pl-3 font-semibold w-36">Preview</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {group.items.map((sequence) => {
              const prefix = String(values[sequence.prefixKey as keyof typeof values] ?? "");
              const next = String(values[sequence.nextKey as keyof typeof values] ?? 1);
              const pKey = sequence.paddingKey as keyof InvoiceNumberingInput;
              const padValue = pKey && values[pKey] != null ? String(values[pKey]) : "4";
              const sample = `${prefix}${next.padStart(Number(padValue) || 1, "0")}`;

              return (
                <tr key={sequence.label} className="hover:bg-surface-muted/30">
                  <td className="py-2 pr-4 font-medium text-foreground">{sequence.label}</td>
                  <td className="py-2 px-3 align-top">
                    <Input
                      id={sequence.prefixKey}
                      aria-label={`${sequence.label} prefix`}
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
                      inputMode="numeric"
                      value={next}
                      disabled={!canEdit}
                      onChange={(e) => setValues((c) => ({ ...c, [sequence.nextKey]: numberAsTyped(e.target.value) }))}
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
                      aria-label={`${sequence.label} digits`}
                      type="number"
                      inputMode="numeric"
                      value={padValue}
                      disabled={!canEdit}
                      onChange={(e) => setValues((c) => ({ ...c, [pKey]: numberAsTyped(e.target.value) }))}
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
      <UnfinishedBanner unfinished={unfinished} />
      <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
        Numbers are given out automatically when documents are created.
        <InfoTip label="How document numbers work">
          Invoices, credit and debit notes, receipts and payments get a draft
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
        />
      ) : null}
    </div>
  );
}
