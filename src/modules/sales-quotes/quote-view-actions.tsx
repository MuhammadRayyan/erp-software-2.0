"use client";

import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { andList } from "@/lib/and-list";
import type { SalesQuoteStatus } from "./quote-service";

export function SalesQuoteViewActions({
  businessId, quoteId, quoteNumber, documentStatus, emailDefaults, hasOrders, state, leftToInvoice,
}: {
  businessId: string; quoteId: string; quoteNumber: string; documentStatus: SalesQuoteStatus; emailDefaults: DocumentEmailDefaults;
  /** It has an order (drafts too); it can still take another. */
  hasOrders: boolean;
  /** Its revisions, the way back and the goods delivered on it. */
  state: TradeDocumentState;
  /** Without an order: its own invoices leave something to invoice. */
  leftToInvoice: boolean;
}) {
  const status = documentStatus;
  const { draftRevision, reopen } = state;
  const delivered = state.delivered.map((note) => note.number);
  const inForce = status === "sent" || status === "accepted";
  // Until it is invoiced in full: by its own invoices, or through an order. It can always take a further order (another phase or LPO).
  const convertible = inForce && !hasOrders && leftToInvoice;

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={quoteId}
      documentNumber={quoteNumber}
      kind="sales-quote"
      status={status}
      emailDefaults={emailDefaults}
      without={[
        !convertible && !hasOrders && "order", !convertible && "invoice",
        // Once something beyond a draft is made from it, changes are made there.
        !state.revisable && "revise", !reopen && "reopen", Boolean(draftRevision) && "deliver",
      ]}
      // Accepted with goods delivered on it, it can't be reopened, only cancelled.
      also={[state.heldByDeliveries && "cancel"]}
      cancelText={delivered.length ? `${andList(delivered)} ${delivered.length === 1 ? "was" : "were"} delivered on this quote.` : undefined}
      reopenPermission={status === "cancelled" && reopen === "issued" ? "approve" : "edit"}
      convertNext={convertible}
    />
  );
}
