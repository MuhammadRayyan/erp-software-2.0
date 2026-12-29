"use client";

import { useCallback } from "react";
import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { ALREADY_MADE, AlreadyMade, type NamedDocument } from "@/components/documents/already-made";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown, OrderInvoiceMode } from "@/modules/documents/engine/order-invoicing-math";
import { copySalesProformaToInvoiceAction, previewSalesProformaInvoiceAction } from "./actions";
import type { SalesProformaStatus } from "./proforma-service";
import { saveAnswer } from "@/lib/action-result";

export function SalesProformaViewActions({
  businessId, proformaId, proformaNumber, documentStatus, emailDefaults, reopen, invoicing,
}: {
  businessId: string;
  proformaId: string;
  proformaNumber: string;
  documentStatus: SalesProformaStatus;
  emailDefaults: DocumentEmailDefaults;
  /** Cancelled: what Reopen makes it. */
  reopen: "issued" | "draft" | null;
  invoicing: {
    noun: string;
    notice: string;
    /** Invoices already made, without an order; `copied`: from this pro forma. */
    invoices: NamedDocument[];
    copied: boolean;
    currencyCode: string;
    minorUnit: number;
    amountsIncludeTax: boolean;
    amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown };
    initial: { mode: OrderInvoiceMode; value: string; amountIncludesVat: boolean };
  };
}) {
  const b = `/b/${businessId}`;
  const preview = useCallback(
    (choice: Parameters<typeof previewSalesProformaInvoiceAction>[2]) => previewSalesProformaInvoiceAction(businessId, proformaId, choice),
    [businessId, proformaId],
  );
  const create = useCallback(async (choice: Parameters<typeof copySalesProformaToInvoiceAction>[2]) => {
    const result = await saveAnswer(copySalesProformaToInvoiceAction(businessId, proformaId, choice));
    return { error: result.error, href: result.invoiceId ? `${b}/sales/invoices/${result.invoiceId}` : undefined };
  }, [b, businessId, proformaId]);

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={proformaId}
      documentNumber={proformaNumber}
      kind="sales-proforma"
      status={documentStatus}
      emailDefaults={emailDefaults}
      without={[!reopen && "reopen"]}
      reopenPermission={reopen === "issued" ? "approve" : "edit"}
      // Copied once, a further copy is the exception.
      invoicing={{ next: !invoicing.copied && invoicing.amounts.remaining.net > 0, window: (onClose) => (
        <ConvertOrderDialog
          onClose={onClose}
          currencyCode={invoicing.currencyCode}
          minorUnit={invoicing.minorUnit}
          amountsIncludeTax={invoicing.amountsIncludeTax}
          amounts={invoicing.amounts}
          preview={preview}
          create={create}
          initial={invoicing.initial}
          noun={invoicing.noun}
          notice={invoicing.notice || <AlreadyMade documents={invoicing.invoices} rest={invoicing.copied && invoicing.invoices.length === 1 ? ALREADY_MADE.fromProforma : ALREADY_MADE.fromQuote} />}
          title="Copy to invoice"
          successMessage="Sales invoice created"
        />
      ) }}
    />
  );
}
