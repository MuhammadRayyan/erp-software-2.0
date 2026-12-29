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
  cancelPurchaseProformaAction,
  copyPurchaseProformaToInvoiceAction,
  deletePurchaseProformaAction,
  duplicatePurchaseProformaAction,
  issuePurchaseProformaAction,
  reopenPurchaseProformaAction,
  previewPurchaseProformaInvoiceAction,
} from "./actions";
import type { PurchaseProformaStatus } from "./proforma-service";
import { saveAnswer } from "@/lib/action-result";

export function PurchaseProformaViewActions({
  businessId, proformaId, proformaNumber, documentStatus, emailDefaults, autoOpenEmail, reopen, invoicing,
}: {
  businessId: string;
  proformaId: string;
  proformaNumber: string;
  documentStatus: PurchaseProformaStatus;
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
  const preview = useCallback(
    (choice: Parameters<typeof previewPurchaseProformaInvoiceAction>[2]) => previewPurchaseProformaInvoiceAction(businessId, proformaId, choice),
    [businessId, proformaId],
  );
  const create = useCallback(async (choice: Parameters<typeof copyPurchaseProformaToInvoiceAction>[2]) => {
    const result = await saveAnswer(copyPurchaseProformaToInvoiceAction(businessId, proformaId, choice));
    return { error: result.error, href: result.href };
  }, [businessId, proformaId]);

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={proformaId}
      documentNumber={proformaNumber}
      kind="purchase-proforma"
      basePath="/purchases/proformas"
      status={status}
      editable={status === "draft" || status === "sent"}
      emailDefaults={emailDefaults}
      autoOpenEmail={autoOpenEmail}
      duplicate={() => duplicatePurchaseProformaAction(businessId, proformaId)}
      reopen={reopen ? { run: () => reopenPurchaseProformaAction(businessId, proformaId), success: "Supplier pro forma reopened", permission: reopen === "issued" ? "approve" : "edit" } : undefined}
      cancel={status === "draft" || status === "sent" ? {
        label: "Cancel pro forma",
        description: "The supplier pro forma will be kept as cancelled.",
        run: () => cancelPurchaseProformaAction(businessId, proformaId),
        success: "Supplier pro forma cancelled",
      } : undefined}
      remove={deleteAction(status, "supplier pro forma", () => deletePurchaseProformaAction(businessId, proformaId))}
      issue={status === "draft" && canApprove ? {
        label: "Record pro forma",
        icon: Send,
        permission: "approve",
        run: () => issuePurchaseProformaAction(businessId, proformaId),
        success: () => "Supplier pro forma recorded",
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
          triggerLabel="Copy to purchase invoice"
          submitLabel="Continue"
        />
      ) : undefined}
    />
  );
}
