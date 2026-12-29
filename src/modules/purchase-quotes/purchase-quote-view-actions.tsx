"use client";

import { DetourLink } from "@/components/detour-link";
import { StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { FileClock, Send, ShoppingCart } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { deleteAction, TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import {
  cancelPurchaseQuoteAction,
  closePurchaseQuoteAction,
  convertPurchaseQuoteToOrderAction,
  createPurchaseQuoteRevisionAction,
  deletePurchaseQuoteAction,
  duplicatePurchaseQuoteAction,
  issuePurchaseQuoteAction,
  makePurchaseQuoteRevisionCurrentAction,
} from "./actions";
import type { PurchaseQuoteStatus } from "./purchase-quote-service";
import { saveAnswer } from "@/lib/action-result";

export function PurchaseQuoteViewActions({
  businessId, quoteId, quoteNumber, documentStatus, emailDefaults, linkedOrder, hasOrders = false,
}: {
  businessId: string; quoteId: string; quoteNumber: string; documentStatus: PurchaseQuoteStatus; emailDefaults: DocumentEmailDefaults;
  /** Shown when the quote has exactly one order; with more, the flow strip lists them. */
  linkedOrder?: { id: string; order_number: string };
  /** The quote already has one or more orders (it can still take another: the supplier's quote ordered in parts). */
  hasOrders?: boolean;
}) {
  const canCreate = useActionPermission("create");
  const canEdit = useActionPermission("edit");
  const canApprove = useActionPermission("approve");
  const status = documentStatus;
  const b = `/b/${businessId}`;

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={quoteId}
      documentNumber={quoteNumber}
      kind="purchase-quote"
      basePath="/purchases/quotes"
      status={status}
      editable={status === "draft" || status === "sent"}
      emailDefaults={emailDefaults}
      duplicate={() => duplicatePurchaseQuoteAction(businessId, quoteId)}
      menuItems={<>
        {["draft", "sent", "accepted"].includes(status) && <StockDocumentMenuItem kind="goods-receipt" businessId={businessId} source={{ quoteId }} />}
        {(status === "sent" || status === "accepted") && canCreate && (
          <DropdownMenuItem permission="create" asChild>
            <DetourLink back="cancel" href={`${b}/purchases/proformas/new?quoteId=${quoteId}`}>
              <FileClock className="size-4" /> New supplier pro forma
            </DetourLink>
          </DropdownMenuItem>
        )}
        {status === "accepted" && hasOrders && canCreate ? (
          // A further order for the quote (another delivery or batch): starts as a new order filled from it.
          <DropdownMenuItem permission="create" asChild>
            <DetourLink back="cancel" href={`${b}/purchases/orders/new?quoteId=${quoteId}`}>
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
        run: () => closePurchaseQuoteAction(businessId, quoteId),
        success: "Purchase quote accepted",
      } : undefined}
      cancel={status === "draft" || status === "sent" ? {
        label: "Cancel quote",
        description: "The quote will be retained as cancelled.",
        run: () => cancelPurchaseQuoteAction(businessId, quoteId),
        success: "Purchase quote cancelled",
      } : undefined}
      remove={deleteAction(status, "purchase quote", () => deletePurchaseQuoteAction(businessId, quoteId))}
      issue={status === "draft" && canApprove ? {
        label: "Issue quote",
        icon: Send,
        permission: "approve",
        run: () => issuePurchaseQuoteAction(businessId, quoteId),
        success: () => "Purchase quote issued",
      } : undefined}
      // Only the current, issued revision can be revised, and only while nothing is made from it yet.
      revise={(status === "sent" || status === "accepted" || status === "rejected") && !hasOrders && canCreate ? {
        run: async () => {
          const result = await saveAnswer(createPurchaseQuoteRevisionAction(businessId, quoteId));
          return { error: result.error, id: result.quoteId };
        },
        success: "New purchase quote revision created",
      } : undefined}
      makeCurrent={status === "superseded" && canEdit && canApprove ? () => makePurchaseQuoteRevisionCurrentAction(businessId, quoteId) : undefined}
      // Also an accepted quote that has no order yet (accepted by hand).
      convert={(status === "sent" || (status === "accepted" && !hasOrders)) && !linkedOrder && canCreate ? {
        label: "Convert to order",
        run: async () => {
          const result = await saveAnswer(convertPurchaseQuoteToOrderAction(businessId, quoteId));
          return { error: result.error, href: result.orderId ? `${b}/purchases/orders/${result.orderId}` : undefined };
        },
        success: "Purchase order created from quote",
      } : undefined}
    />
  );
}
