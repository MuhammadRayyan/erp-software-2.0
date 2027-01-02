"use client";

import { returnsToQuoteText, TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import type { SalesOrderStatus } from "./sales-order-service";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";

export function SalesOrderViewActions({
  businessId, orderId, orderNumber, documentStatus, state, emailDefaults, leftToInvoice,
}: {
  businessId: string;
  orderId: string;
  orderNumber: string;
  documentStatus: SalesOrderStatus;
  /** Its revisions and the way back; completed it can also be cancelled while nothing is made from it. */
  state: Pick<TradeDocumentState, "draftRevision" | "revisable" | "reopen" | "cancelBlock" | "returnsToQuote">;
  emailDefaults: DocumentEmailDefaults;
  /** Its invoices, drafts too, don't cover it yet. */
  leftToInvoice: boolean;
}) {
  const status = documentStatus;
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
      also={[status === "completed" && !state.cancelBlock && "cancel"]}
      cancelText={returnsToQuoteText(state.returnsToQuote)}
      cancelBlock={state.cancelBlock}
      reopenPermission={status === "cancelled" && state.reopen === "issued" ? "approve" : "edit"}
      // An order can take invoices while active and, above its amount, once completed (as in Manager).
      convertNext={leftToInvoice}
    />
  );
}
