"use client";

import { useCallback, useState } from "react";
import { useActionPermission } from "@/components/permissions-provider";
import { ALREADY_MADE, AlreadyMade, type NamedDocument } from "@/components/documents/already-made";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import { NewOrderFromQuote } from "@/components/documents/new-order-from-quote";
import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import { leavesSomethingToInvoice, type AmountBreakdown } from "@/modules/documents/engine/order-invoicing-math";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { andList } from "@/lib/and-list";
import { convertSalesQuoteToInvoiceAction, previewSalesQuoteInvoiceAction } from "./actions";
import type { SalesQuoteStatus } from "./quote-service";
import { saveAnswer } from "@/lib/action-result";

export function SalesQuoteViewActions({
  businessId, quoteId, quoteNumber, documentStatus, emailDefaults, hasOrders, state, invoicing,
}: {
  businessId: string; quoteId: string; quoteNumber: string; documentStatus: SalesQuoteStatus; emailDefaults: DocumentEmailDefaults;
  /** It has an order (drafts too); it can still take another. */
  hasOrders: boolean;
  /** Its revisions, the way back and the goods delivered on it. */
  state: TradeDocumentState;
  /** Without an order: what its own invoices leave to invoice. */
  invoicing: { currencyCode: string; minorUnit: number; amountsIncludeTax: boolean; amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown }; invoices: NamedDocument[] };
}) {
  const canCreate = useActionPermission("create");
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const status = documentStatus;
  const { draftRevision, reopen } = state;
  const delivered = state.delivered.map((note) => note.number);
  const inForce = status === "sent" || status === "accepted";
  // Until it is invoiced in full: by its own invoices, or through an order.
  const convertible = inForce && !hasOrders && canCreate && leavesSomethingToInvoice({ invoiceCount: invoicing.invoices.length, amounts: invoicing.amounts });
  const preview = useCallback(
    (choice: Parameters<typeof previewSalesQuoteInvoiceAction>[2]) => previewSalesQuoteInvoiceAction(businessId, quoteId, choice),
    [businessId, quoteId],
  );
  const createInvoice = useCallback(async (choice: Parameters<typeof convertSalesQuoteToInvoiceAction>[2]) => {
    const result = await saveAnswer(convertSalesQuoteToInvoiceAction(businessId, quoteId, choice));
    return { error: result.error, href: result.invoiceId ? `/b/${businessId}/sales/invoices/${result.invoiceId}` : undefined };
  }, [businessId, quoteId]);

  return (
    <>
      <TradeDocumentViewActions
        businessId={businessId}
        documentId={quoteId}
        documentNumber={quoteNumber}
        kind="sales-quote"
        status={status}
        emailDefaults={emailDefaults}
        without={[
          !convertible && "order", !convertible && "invoice",
          // Once something beyond a draft is made from it, changes are made there.
          !state.revisable && "revise", !reopen && "reopen", Boolean(draftRevision) && "deliver",
        ]}
        // Accepted with goods delivered on it, it can't be reopened, only cancelled.
        also={[state.heldByDeliveries && "cancel"]}
        cancelText={delivered.length ? `${andList(delivered)} ${delivered.length === 1 ? "was" : "were"} delivered on this quote.` : undefined}
        reopenPermission={status === "cancelled" && reopen === "issued" ? "approve" : "edit"}
        onInvoice={() => setInvoiceOpen(true)}
        // A further order for the quote (another phase or LPO): starts as a new order filled from it.
        menuItems={inForce && hasOrders && canCreate ? <NewOrderFromQuote href={`/b/${businessId}/sales/orders/new?quoteId=${quoteId}`} /> : undefined}
      />
      {convertible && (
        <ConvertOrderDialog
          open={invoiceOpen}
          onOpenChange={setInvoiceOpen}
          currencyCode={invoicing.currencyCode}
          minorUnit={invoicing.minorUnit}
          amountsIncludeTax={invoicing.amountsIncludeTax}
          amounts={invoicing.amounts}
          preview={preview}
          create={createInvoice}
          noun="quote"
          notice={<AlreadyMade documents={invoicing.invoices} rest={ALREADY_MADE.fromQuote} />}
          successMessage="Sales invoice created"
        />
      )}
    </>
  );
}
