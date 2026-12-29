"use client";

import { useCallback } from "react";
import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { convertSalesOrderToInvoiceAction, previewSalesOrderInvoiceAction } from "./actions";
import type { SalesOrderStatus } from "./sales-order-service";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown } from "@/modules/documents/engine/order-invoicing-math";
import { saveAnswer } from "@/lib/action-result";

export function SalesOrderViewActions({
  businessId, orderId, orderNumber, documentStatus, state, emailDefaults, invoicing,
}: {
  businessId: string;
  orderId: string;
  orderNumber: string;
  documentStatus: SalesOrderStatus;
  /** Its revisions and the way back; closed by hand it can also be cancelled while nothing is made from it. */
  state: Pick<TradeDocumentState, "draftRevision" | "revisable" | "reopen" | "cancelBlock">;
  emailDefaults: DocumentEmailDefaults;
  /** Shown only when the order has exactly one invoice; with more, the page lists them. */
  /** Net of VAT, in the order's currency. */
  invoicing: { currencyCode: string; minorUnit: number; amountsIncludeTax: boolean; amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown }; hasInvoices: boolean };
}) {
  const status = documentStatus;
  // Goods can still be shipped once the order is invoiced in full (completed), while some are left to deliver.
  const previewInvoice = useCallback(
    (choice: Parameters<typeof previewSalesOrderInvoiceAction>[2]) => previewSalesOrderInvoiceAction(businessId, orderId, choice),
    [businessId, orderId],
  );
  const createInvoice = useCallback(async (choice: Parameters<typeof convertSalesOrderToInvoiceAction>[2]) => {
    const result = await saveAnswer(convertSalesOrderToInvoiceAction(businessId, orderId, choice));
    return { error: result.error, href: result.invoiceId ? `/b/${businessId}/sales/invoices/${result.invoiceId}` : undefined };
  }, [businessId, orderId]);

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={orderId}
      documentNumber={orderNumber}
      kind="sales-order"
      status={status}
      emailDefaults={emailDefaults}
      // Only the current, issued revision can be revised, and only while nothing is made from it yet; after that the order is edited.
      without={[!state.revisable && "revise", !state.reopen && "reopen"]}
      also={[status === "completed" && Boolean(state.reopen) && !invoicing.hasInvoices && "cancel"]}
      cancelBlock={state.cancelBlock}
      reopenPermission={status === "cancelled" && state.reopen === "issued" ? "approve" : "edit"}
      // An order can take invoices while active and, above its amount, once completed (as in Manager).
      invoicing={{ next: invoicing.amounts.remaining.net > 0, window: (onClose) => <ConvertOrderDialog onClose={onClose} currencyCode={invoicing.currencyCode} minorUnit={invoicing.minorUnit} amountsIncludeTax={invoicing.amountsIncludeTax} amounts={invoicing.amounts} preview={previewInvoice} create={createInvoice} successMessage="Sales invoice created" /> }}
    />
  );
}
