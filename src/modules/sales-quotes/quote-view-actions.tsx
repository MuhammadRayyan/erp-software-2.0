"use client";

import { DetourLink } from "@/components/detour-link";
import { StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { FileClock, ReceiptText, Send, ShoppingCart } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { deleteAction, TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import {
  cancelSalesQuoteAction,
  closeSalesQuoteAction,
  convertSalesQuoteToOrderAction,
  createSalesQuoteRevisionAction,
  deleteSalesQuoteAction,
  duplicateSalesQuoteAction,
  issueSalesQuoteAction,
  makeSalesQuoteRevisionCurrentAction,
} from "./actions";
import type { SalesQuoteStatus } from "./quote-service";
import { saveAnswer } from "@/lib/action-result";

export function SalesQuoteViewActions({
  businessId, quoteId, quoteNumber, documentStatus, emailDefaults, linkedOrder, linkedInvoice, autoOpenEmail, hasOrders = false,
}: {
  businessId: string; quoteId: string; quoteNumber: string; documentStatus: SalesQuoteStatus; emailDefaults: DocumentEmailDefaults;
  /** Shown when the quote has exactly one order; with more, the flow strip lists them. */
  linkedOrder?: { id: string; order_number: string };
  /** The quote already has one or more orders (it can still take another). */
  hasOrders?: boolean;
  /** An invoice made straight from the quote (no order in between). */
  linkedInvoice?: { id: string; invoice_number: string };
  autoOpenEmail?: boolean;
}) {
  const canCreate = useActionPermission("create");
  const canEdit = useActionPermission("edit");
  const canApprove = useActionPermission("approve");
  const status = documentStatus;
  const madeInto = Boolean(hasOrders || linkedOrder || linkedInvoice);
  const b = `/b/${businessId}`;

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={quoteId}
      documentNumber={quoteNumber}
      kind="sales-quote"
      basePath="/sales/quotes"
      status={status}
      editable={status === "draft" || status === "sent"}
      emailDefaults={emailDefaults}
      autoOpenEmail={autoOpenEmail}
      duplicate={() => duplicateSalesQuoteAction(businessId, quoteId)}
      menuItems={<>
        {["draft", "sent", "accepted"].includes(status) && <StockDocumentMenuItem kind="delivery-note" businessId={businessId} source={{ quoteId }} />}
        {(status === "sent" || status === "accepted") && canCreate && (
          <DropdownMenuItem permission="create" asChild>
            <DetourLink back="cancel" href={`${b}/sales/proformas/new?quoteId=${quoteId}`}>
              <FileClock className="size-4" /> New pro forma invoice
            </DetourLink>
          </DropdownMenuItem>
        )}
        {(status === "sent" || status === "accepted") && !madeInto && canCreate ? (
          <DropdownMenuItem permission="create" asChild>
            <DetourLink back="cancel" href={`${b}/sales/invoices/new?quoteId=${quoteId}`}>
              <ReceiptText className="size-4" /> Convert to invoice
            </DetourLink>
          </DropdownMenuItem>
        ) : status === "accepted" && hasOrders && canCreate ? (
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
      cancel={status === "draft" || status === "sent" ? {
        label: "Cancel quote",
        description: "The quote will be retained as cancelled.",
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
      // Only the current, issued revision can be revised, and only while nothing is made from it yet.
      revise={(status === "sent" || status === "accepted" || status === "rejected") && !madeInto && canCreate ? {
        run: async () => {
          const result = await saveAnswer(createSalesQuoteRevisionAction(businessId, quoteId));
          return { error: result.error, id: result.quoteId };
        },
        success: "New quote revision created",
      } : undefined}
      makeCurrent={status === "superseded" && canEdit && canApprove ? () => makeSalesQuoteRevisionCurrentAction(businessId, quoteId) : undefined}
      // Also an accepted quote that nothing was made from yet (accepted by hand).
      convert={(status === "sent" || (status === "accepted" && !hasOrders && !linkedInvoice)) && !linkedOrder && !linkedInvoice && canCreate ? {
        label: "Convert to order",
        run: async () => {
          const result = await saveAnswer(convertSalesQuoteToOrderAction(businessId, quoteId));
          return { error: result.error, href: result.orderId ? `${b}/sales/orders/${result.orderId}` : undefined };
        },
        success: "Sales order created",
      } : undefined}
    />
  );
}
