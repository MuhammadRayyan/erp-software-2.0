"use client";

import { useCallback } from "react";
import { Send } from "lucide-react";
import { useActionPermission } from "@/components/permissions-provider";
import { deleteAction, TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { ALREADY_MADE, AlreadyMade, type NamedDocument } from "@/components/documents/already-made";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown, OrderInvoiceMode } from "@/modules/documents/engine/order-invoicing-math";
import {
  cancelSalesProformaAction,
  copySalesProformaToInvoiceAction,
  deleteSalesProformaAction,
  duplicateSalesProformaAction,
  issueSalesProformaAction,
  reopenSalesProformaAction,
  previewSalesProformaInvoiceAction,
} from "./actions";
import type { SalesProformaStatus } from "./proforma-service";
import { saveAnswer } from "@/lib/action-result";

export function SalesProformaViewActions({
  businessId, proformaId, proformaNumber, documentStatus, emailDefaults, autoOpenEmail, reopen, invoicing,
}: {
  businessId: string;
  proformaId: string;
  proformaNumber: string;
  documentStatus: SalesProformaStatus;
  emailDefaults: DocumentEmailDefaults;
  autoOpenEmail?: boolean;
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
  const canCreate = useActionPermission("create");
  const canApprove = useActionPermission("approve");
  const status = documentStatus;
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
      basePath="/sales/proformas"
      status={status}
      editable={status === "draft" || status === "sent"}
      emailDefaults={emailDefaults}
      autoOpenEmail={autoOpenEmail}
      duplicate={() => duplicateSalesProformaAction(businessId, proformaId)}
      reopen={reopen ? { run: () => reopenSalesProformaAction(businessId, proformaId), success: "Pro forma invoice reopened", permission: reopen === "issued" ? "approve" : "edit" } : undefined}
      cancel={status === "draft" || status === "sent" ? {
        label: "Cancel pro forma",
        description: "The pro forma invoice will be kept as cancelled.",
        run: () => cancelSalesProformaAction(businessId, proformaId),
        success: "Pro forma invoice cancelled",
      } : undefined}
      remove={deleteAction(status, "pro forma invoice", () => deleteSalesProformaAction(businessId, proformaId))}
      issue={status === "draft" && canApprove ? {
        label: "Issue pro forma",
        icon: Send,
        permission: "approve",
        run: () => issueSalesProformaAction(businessId, proformaId),
        success: () => "Pro forma invoice issued",
      } : undefined}
      extraButtons={status === "sent" && canCreate ? (
        <ConvertOrderDialog
          currencyCode={invoicing.currencyCode}
          minorUnit={invoicing.minorUnit}
          amountsIncludeTax={invoicing.amountsIncludeTax}
          amounts={invoicing.amounts}
          preview={preview}
          create={create}
          initial={invoicing.initial}
          noun={invoicing.noun}
          notice={invoicing.notice || <AlreadyMade documents={invoicing.invoices} rest={invoicing.copied && invoicing.invoices.length === 1 ? ALREADY_MADE.fromProforma : ALREADY_MADE.fromQuote} />}
          triggerLabel="Copy to invoice"
          successMessage="Sales invoice created"
        />
      ) : undefined}
    />
  );
}
