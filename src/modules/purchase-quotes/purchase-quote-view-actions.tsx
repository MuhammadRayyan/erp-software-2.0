"use client";

import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import type { PurchaseQuoteStatus } from "./purchase-quote-service";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import { andList } from "@/lib/and-list";

export function PurchaseQuoteViewActions({
  businessId, quoteId, quoteNumber, documentStatus, request, emailDefaults, hasOrders, state,
}: {
  businessId: string; quoteId: string; quoteNumber: string; documentStatus: PurchaseQuoteStatus; /** It only asks for prices. */ request: boolean; emailDefaults: DocumentEmailDefaults;
  /** The quote already has one or more orders (it can still take another: the supplier's quote ordered in parts). */
  hasOrders: boolean;
  /** Its revisions, the way back and the goods received on it. */
  state: TradeDocumentState;
}) {
  const delivered = state.delivered.map((receipt) => receipt.number);
  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={quoteId}
      documentNumber={quoteNumber}
      kind="purchase-quote"
      steps={request ? "price-request" : undefined}
      status={documentStatus}
      emailDefaults={emailDefaults}
      without={[
        // Once something beyond a draft is made from it, changes are made there.
        !state.revisable && "revise", !state.reopen && "reopen", Boolean(state.draftRevision) && "deliver",
      ]}
      // Accepted with goods received on it, it can't be reopened, only cancelled.
      also={[state.heldByDeliveries && "cancel"]}
      cancelText={delivered.length ? `${andList(delivered)} ${delivered.length === 1 ? "was" : "were"} received on this quote.` : undefined}
      reopenPermission={documentStatus === "cancelled" && state.reopen === "issued" ? "approve" : "edit"}
      // A further order for the quote (another delivery or batch) stands under More.
      convertNext={!hasOrders}
    />
  );
}
