"use client";

import { useCallback } from "react";
import { Banknote, ReceiptText, Send } from "lucide-react";
import Link from "@/components/ui/link";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { deleteAction, TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown, OrderInvoiceMode } from "@/modules/documents/engine/order-invoicing-math";
import {
  cancelSalesProformaAction,
  copySalesProformaToInvoiceAction,
  deleteSalesProformaAction,
  duplicateSalesProformaAction,
  issueSalesProformaAction,
  previewSalesProformaInvoiceAction,
} from "./actions";
import type { SalesProformaStatus } from "./proforma-service";

export function SalesProformaViewActions({
  businessId, proformaId, proformaNumber, documentStatus, emailDefaults, autoOpenEmail, linkedInvoice, advanceHref, invoicing,
}: {
  businessId: string;
  proformaId: string;
  proformaNumber: string;
  documentStatus: SalesProformaStatus;
  emailDefaults: DocumentEmailDefaults;
  autoOpenEmail?: boolean;
  linkedInvoice?: { id: string; number: string };
  /** Record receipt, filled in with what is still to be received. */
  advanceHref: string;
  invoicing: {
    noun: string;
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
    const result = await copySalesProformaToInvoiceAction(businessId, proformaId, choice);
    return { error: result.error, href: result.invoiceId ? `${b}/sales/invoices/${result.invoiceId}` : undefined };
  }, [b, businessId, proformaId]);

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={proformaId}
      documentNumber={proformaNumber}
      kind="sales-proforma"
      documentType="Pro forma invoice"
      basePath="/sales/proformas"
      editable={status === "draft" || status === "sent"}
      emailDefaults={emailDefaults}
      autoOpenEmail={autoOpenEmail}
      duplicate={() => duplicateSalesProformaAction(businessId, proformaId)}
      menuItems={status === "sent" && canCreate ? (
        <DropdownMenuItem permission="create" asChild>
          <Link href={advanceHref}>
            <Banknote className="size-4" /> Record receipt
          </Link>
        </DropdownMenuItem>
      ) : undefined}
      cancel={status === "draft" || status === "sent" ? {
        label: "Cancel pro forma",
        description: "The pro forma invoice will be kept as cancelled. Receipts recorded against it are not changed.",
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
          triggerLabel="Copy to invoice"
          successMessage="Sales invoice created"
        />
      ) : undefined}
      linked={linkedInvoice ? { href: `${b}/sales/invoices/${linkedInvoice.id}`, label: `Invoice: ${linkedInvoice.number}`, icon: ReceiptText } : undefined}
    />
  );
}
