"use client";

import { ReceiptText, Send, ShoppingCart } from "lucide-react";
import Link from "@/components/ui/link";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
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

export function PurchaseQuoteViewActions({
  businessId, quoteId, quoteNumber, documentStatus, emailDefaults, linkedOrder,
}: {
  businessId: string; quoteId: string; quoteNumber: string; documentStatus: PurchaseQuoteStatus; emailDefaults: DocumentEmailDefaults;
  linkedOrder?: { id: string; order_number: string };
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
      documentType="Purchase quote"
      basePath="/purchases/quotes"
      editable={status === "draft" || status === "sent"}
      emailDefaults={emailDefaults}
      duplicate={() => duplicatePurchaseQuoteAction(businessId, quoteId)}
      menuItems={
        (status === "sent" || status === "accepted") && canCreate ? (
          <DropdownMenuItem permission="create" asChild>
            <Link href={`${b}/purchases/invoices/new?quoteId=${quoteId}`}>
              <ReceiptText className="size-4" /> Create purchase invoice
            </Link>
          </DropdownMenuItem>
        ) : undefined
      }
      // A supplier's quote is accepted rather than closed.
      close={status === "sent" ? {
        label: "Accept quote",
        description: "The quote is marked as accepted.",
        tone: "primary",
        icon: "check",
        run: () => closePurchaseQuoteAction(businessId, quoteId),
        success: "Purchase quote accepted.",
      } : undefined}
      cancel={status === "draft" || status === "sent" ? {
        label: "Cancel quote",
        description: "The quote will be retained as cancelled.",
        run: () => cancelPurchaseQuoteAction(businessId, quoteId),
        success: "Purchase quote cancelled.",
      } : undefined}
      deleteDraft={status === "draft" ? {
        description: "This permanently removes the draft purchase quote.",
        run: () => deletePurchaseQuoteAction(businessId, quoteId),
        success: "Draft purchase quote deleted.",
      } : undefined}
      issue={status === "draft" && canApprove ? {
        label: "Issue quote",
        icon: Send,
        permission: "approve",
        run: () => issuePurchaseQuoteAction(businessId, quoteId),
        success: () => "Purchase quote issued.",
      } : undefined}
      // Only the current, issued revision can be revised, and only while nothing is made from it yet.
      revise={(status === "sent" || status === "accepted" || status === "rejected") && !linkedOrder && canCreate ? {
        run: async () => {
          const result = await createPurchaseQuoteRevisionAction(businessId, quoteId);
          return { error: result.error, id: result.quoteId };
        },
        success: "New purchase quote revision created.",
      } : undefined}
      makeCurrent={status === "superseded" && canEdit && canApprove ? () => makePurchaseQuoteRevisionCurrentAction(businessId, quoteId) : undefined}
      linked={linkedOrder ? { href: `${b}/purchases/orders/${linkedOrder.id}`, label: `Order: ${linkedOrder.order_number}`, icon: ShoppingCart } : undefined}
      convert={status === "sent" && canCreate ? {
        label: "Convert to order",
        run: async () => {
          const result = await convertPurchaseQuoteToOrderAction(businessId, quoteId);
          return { error: result.error, href: result.orderId ? `${b}/purchases/orders/${result.orderId}` : undefined };
        },
        success: "Purchase order created from quote.",
      } : undefined}
    />
  );
}
