"use client";

import { useActionPermission } from "@/components/permissions-provider";
import { NewOrderFromQuote } from "@/components/documents/new-order-from-quote";
import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import type { PurchaseQuoteStatus } from "./purchase-quote-service";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import { andList } from "@/lib/and-list";

export function PurchaseQuoteViewActions({
  businessId, quoteId, quoteNumber, documentStatus, emailDefaults, hasOrders, state,
}: {
  businessId: string; quoteId: string; quoteNumber: string; documentStatus: PurchaseQuoteStatus; emailDefaults: DocumentEmailDefaults;
  /** The quote already has one or more orders (it can still take another: the supplier's quote ordered in parts). */
  hasOrders: boolean;
  /** Its revisions, the way back and the goods received on it. */
  state: TradeDocumentState;
}) {
  const canCreate = useActionPermission("create");
  const inForce = documentStatus === "sent" || documentStatus === "accepted";
  const delivered = state.delivered.map((receipt) => receipt.number);
  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={quoteId}
      documentNumber={quoteNumber}
      kind="purchase-quote"
      status={documentStatus}
      emailDefaults={emailDefaults}
      without={[
        hasOrders && "order",
        // Once something beyond a draft is made from it, changes are made there.
        !state.revisable && "revise", !state.reopen && "reopen", Boolean(state.draftRevision) && "deliver",
      ]}
      // Accepted with goods received on it, it can't be reopened, only cancelled.
      also={[state.heldByDeliveries && "cancel"]}
      cancelText={delivered.length ? `${andList(delivered)} ${delivered.length === 1 ? "was" : "were"} received on this quote.` : undefined}
      reopenPermission={documentStatus === "cancelled" && state.reopen === "issued" ? "approve" : "edit"}
      // A further order for the quote (another delivery or batch): starts as a new order filled from it.
      menuItems={inForce && hasOrders && canCreate ? <NewOrderFromQuote href={`/b/${businessId}/purchases/orders/new?quoteId=${quoteId}`} /> : undefined}
    />
  );
}
