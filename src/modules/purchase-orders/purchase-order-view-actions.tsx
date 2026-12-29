"use client";

import { useCallback } from "react";
import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { previewPurchaseOrderBillAction } from "./actions";
import type { PurchaseOrderStatus } from "./purchase-order-service";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown } from "@/modules/documents/engine/order-invoicing-math";

export function PurchaseOrderViewActions({
  businessId, orderId, orderNumber, status, state, emailDefaults, invoicing,
}: {
  businessId: string; orderId: string; orderNumber: string; status: PurchaseOrderStatus;
  /** Its revisions and the way back; closed by hand it can also be cancelled while nothing is made from it. */
  state: Pick<TradeDocumentState, "draftRevision" | "revisable" | "reopen" | "cancelBlock">;
  emailDefaults: DocumentEmailDefaults;
  /** Shown when the order has exactly one bill; with more, the flow strip lists them. */
  invoicing: {
    currencyCode: string;
    minorUnit: number;
    amountsIncludeTax: boolean;
    amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown };
    hasInvoices: boolean;
  };
}) {
  const b = `/b/${businessId}`;
  const previewBill = useCallback(
    (choice: Parameters<typeof previewPurchaseOrderBillAction>[2]) => previewPurchaseOrderBillAction(businessId, orderId, choice),
    [businessId, orderId],
  );
  // The bill form opens filled in with this part; the supplier's invoice number is entered there before saving.
  const openBill = useCallback(async (choice: { mode: string; value: string; amountIncludesVat: boolean }) => {
    const query = new URLSearchParams({ orderId, part: choice.mode });
    if (choice.mode !== "remaining") query.set("value", choice.value);
    if (choice.mode === "amount" && choice.amountIncludesVat) query.set("withVat", "1");
    return { href: `${b}/purchases/invoices/new?${query.toString()}` };
  }, [b, orderId]);

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={orderId}
      documentNumber={orderNumber}
      kind="purchase-order"
      status={status}
      emailDefaults={emailDefaults}
      // Only the current, issued revision can be revised, and only while nothing is made from it yet; after that the order is edited.
      without={[!state.revisable && "revise", !state.reopen && "reopen"]}
      also={[status === "closed" && Boolean(state.reopen) && !invoicing.hasInvoices && "cancel"]}
      cancelBlock={state.cancelBlock}
      reopenPermission={status === "cancelled" && state.reopen === "issued" ? "approve" : "edit"}
      // An order can be billed in parts while issued and, above its amount, once closed (as in Manager).
      invoicing={{ next: invoicing.amounts.remaining.net > 0, window: (onClose) => <ConvertOrderDialog onClose={onClose} currencyCode={invoicing.currencyCode} minorUnit={invoicing.minorUnit} amountsIncludeTax={invoicing.amountsIncludeTax} amounts={invoicing.amounts} preview={previewBill} create={openBill} submitLabel="Continue" /> }}
    />
  );
}
