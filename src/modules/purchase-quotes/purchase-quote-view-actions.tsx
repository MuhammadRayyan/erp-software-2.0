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
  declinePurchaseQuoteAction,
  deletePurchaseQuoteAction,
  duplicatePurchaseQuoteAction,
  issuePurchaseQuoteAction,
  makePurchaseQuoteRevisionCurrentAction,
  reopenPurchaseQuoteAction,
} from "./actions";
import type { PurchaseQuoteStatus } from "./purchase-quote-service";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import { andList } from "@/lib/and-list";
import { saveAnswer } from "@/lib/action-result";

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
  const canEdit = useActionPermission("edit");
  const canApprove = useActionPermission("approve");
  const status = documentStatus;
  const inForce = status === "sent" || status === "accepted";
  const delivered = state.delivered.map((receipt) => receipt.number);
  const b = `/b/${businessId}`;

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={quoteId}
      documentNumber={quoteNumber}
      kind="purchase-quote"
      basePath="/purchases/quotes"
      status={status}
      // Accepted: its reference, validity and wording.
      editable={["draft", "sent", "accepted"].includes(status)}
      emailDefaults={emailDefaults}
      duplicate={() => duplicatePurchaseQuoteAction(businessId, quoteId)}
      menuItems={<>
        {["draft", "sent", "accepted"].includes(status) && !state.draftRevision && <StockDocumentMenuItem kind="goods-receipt" businessId={businessId} source={{ quoteId }} />}
        {inForce && canCreate && (
          <DropdownMenuItem permission="create" asChild>
            <DetourLink back="cancel" href={`${b}/purchases/proformas/new?quoteId=${quoteId}`}>
              <FileClock className="size-4" /> New supplier pro forma
            </DetourLink>
          </DropdownMenuItem>
        )}
        {inForce && hasOrders && canCreate ? (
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
      decline={status === "sent" ? { run: () => declinePurchaseQuoteAction(businessId, quoteId), success: "Purchase quote declined" } : undefined}
      reopen={state.reopen && canEdit ? { run: () => reopenPurchaseQuoteAction(businessId, quoteId), success: "Purchase quote reopened", permission: status === "cancelled" && state.reopen === "issued" ? "approve" : "edit" } : undefined}
      cancel={(status === "draft" && !state.draftRevision) || status === "sent" || state.heldByDeliveries ? {
        label: "Cancel quote",
        description: `${delivered.length ? `${andList(delivered)} ${delivered.length === 1 ? "was" : "were"} received on this quote. ` : ""}The quote will be retained as cancelled.`,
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
      // Once something beyond a draft is made from it, changes are made there.
      revise={(inForce || status === "rejected") && state.revisable && canCreate ? {
        run: async () => {
          const result = await saveAnswer(createPurchaseQuoteRevisionAction(businessId, quoteId));
          return { error: result.error, id: result.quoteId };
        },
        success: "New purchase quote revision created",
      } : undefined}
      makeCurrent={status === "superseded" && canEdit && canApprove ? () => makePurchaseQuoteRevisionCurrentAction(businessId, quoteId) : undefined}
      convert={inForce && !hasOrders && canCreate ? {
        label: "Convert to order",
        run: async () => {
          const result = await saveAnswer(convertPurchaseQuoteToOrderAction(businessId, quoteId));
          return { error: result.error, made: result.made, href: result.orderId ? `${b}/purchases/orders/${result.orderId}` : undefined };
        },
        success: "Purchase order created from quote",
      } : undefined}
    />
  );
}
