"use client";

import { DetourLink } from "@/components/detour-link";
import { StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { useCallback, useState } from "react";
import { FileClock, ReceiptText, Send, ShoppingCart } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { ALREADY_MADE, AlreadyMade, type NamedDocument } from "@/components/documents/already-made";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import { deleteAction, TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import { leavesSomethingToInvoice, type AmountBreakdown } from "@/modules/documents/engine/order-invoicing-math";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { andList } from "@/lib/and-list";
import {
  cancelSalesQuoteAction,
  closeSalesQuoteAction,
  convertSalesQuoteToInvoiceAction,
  convertSalesQuoteToOrderAction,
  createSalesQuoteRevisionAction,
  declineSalesQuoteAction,
  deleteSalesQuoteAction,
  duplicateSalesQuoteAction,
  issueSalesQuoteAction,
  makeSalesQuoteRevisionCurrentAction,
  previewSalesQuoteInvoiceAction,
  reopenSalesQuoteAction,
} from "./actions";
import type { SalesQuoteStatus } from "./quote-service";
import { saveAnswer } from "@/lib/action-result";

export function SalesQuoteViewActions({
  businessId, quoteId, quoteNumber, documentStatus, emailDefaults, autoOpenEmail, hasOrders, state, invoicing,
}: {
  businessId: string; quoteId: string; quoteNumber: string; documentStatus: SalesQuoteStatus; emailDefaults: DocumentEmailDefaults;
  autoOpenEmail?: boolean;
  /** It has an order (drafts too); it can still take another. */
  hasOrders: boolean;
  /** Its revisions, the way back and the goods delivered on it. */
  state: TradeDocumentState;
  /** Without an order: what its own invoices leave to invoice. */
  invoicing: { currencyCode: string; minorUnit: number; amountsIncludeTax: boolean; amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown }; invoices: NamedDocument[] };
}) {
  const canCreate = useActionPermission("create");
  const canEdit = useActionPermission("edit");
  const canApprove = useActionPermission("approve");
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const status = documentStatus;
  const b = `/b/${businessId}`;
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
        basePath="/sales/quotes"
        status={status}
        // Accepted: its reference, validity and wording.
        editable={["draft", "sent", "accepted"].includes(status)}
        emailDefaults={emailDefaults}
        autoOpenEmail={autoOpenEmail}
        duplicate={() => duplicateSalesQuoteAction(businessId, quoteId)}
        menuItems={<>
          {["draft", "sent", "accepted"].includes(status) && !draftRevision && <StockDocumentMenuItem kind="delivery-note" businessId={businessId} source={{ quoteId }} />}
          {inForce && canCreate && (
            <DropdownMenuItem permission="create" asChild>
              <DetourLink back="cancel" href={`${b}/sales/proformas/new?quoteId=${quoteId}`}>
                <FileClock className="size-4" /> New pro forma invoice
              </DetourLink>
            </DropdownMenuItem>
          )}
          {convertible ? (
            <DropdownMenuItem permission="create" onSelect={() => setInvoiceOpen(true)}>
              <ReceiptText className="size-4" /> Convert to invoice
            </DropdownMenuItem>
          ) : inForce && hasOrders && canCreate ? (
            // A further order for the quote (another phase or LPO): starts as a new order filled from it.
            <DropdownMenuItem permission="create" asChild>
              <DetourLink back="cancel" href={`${b}/sales/orders/new?quoteId=${quoteId}`}>
                <ShoppingCart className="size-4" /> New order from quote
              </DetourLink>
            </DropdownMenuItem>
          ) : null}
        </>}
        close={status === "sent" ? {
          label: "Accept quote",
          description: "The quote is marked as accepted.",
          tone: "primary",
          icon: "check",
          run: () => closeSalesQuoteAction(businessId, quoteId),
          success: "Sales quote accepted",
        } : undefined}
        decline={status === "sent" ? { run: () => declineSalesQuoteAction(businessId, quoteId), success: "Sales quote declined" } : undefined}
        reopen={reopen && canEdit ? { run: () => reopenSalesQuoteAction(businessId, quoteId), success: "Sales quote reopened", permission: status === "cancelled" && reopen === "issued" ? "approve" : "edit" } : undefined}
        cancel={(status === "draft" && !draftRevision) || status === "sent" || state.heldByDeliveries ? {
          label: "Cancel quote",
          description: `${delivered.length ? `${andList(delivered)} ${delivered.length === 1 ? "was" : "were"} delivered on this quote. ` : ""}The quote will be retained as cancelled.`,
          run: () => cancelSalesQuoteAction(businessId, quoteId),
          success: "Sales quote cancelled",
        } : undefined}
        remove={deleteAction(status, "sales quote", () => deleteSalesQuoteAction(businessId, quoteId))}
        issue={status === "draft" && canApprove ? {
          label: "Issue quote",
          icon: Send,
          permission: "approve",
          run: () => issueSalesQuoteAction(businessId, quoteId),
          success: () => "Sales quote issued",
        } : undefined}
        // Once something beyond a draft is made from it, changes are made there.
        revise={(inForce || status === "rejected") && state.revisable && canCreate ? {
          run: async () => {
            const result = await saveAnswer(createSalesQuoteRevisionAction(businessId, quoteId));
            return { error: result.error, id: result.quoteId };
          },
          success: "New quote revision created",
        } : undefined}
        makeCurrent={status === "superseded" && canEdit && canApprove ? () => makeSalesQuoteRevisionCurrentAction(businessId, quoteId) : undefined}
        convert={convertible ? {
          label: "Convert to order",
          run: async () => {
            const result = await saveAnswer(convertSalesQuoteToOrderAction(businessId, quoteId));
            return { error: result.error, made: result.made, href: result.orderId ? `${b}/sales/orders/${result.orderId}` : undefined };
          },
          success: "Sales order created",
        } : undefined}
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
