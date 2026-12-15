"use client";

import { useCallback } from "react";
import { FileClock, PackagePlus, ReceiptText, Send } from "lucide-react";
import Link from "@/components/ui/link";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";
import { deleteAction, TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import {
  cancelPurchaseOrderAction,
  closePurchaseOrderAction,
  reopenPurchaseOrderAction,
  createPurchaseOrderRevisionAction,
  deletePurchaseOrderAction,
  duplicatePurchaseOrderAction,
  issuePurchaseOrderAction,
  makePurchaseOrderRevisionCurrentAction,
  previewPurchaseOrderBillAction,
} from "./actions";
import type { PurchaseOrderStatus } from "./purchase-order-service";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown } from "@/modules/documents/engine/order-invoicing-math";

export function PurchaseOrderViewActions({
  businessId, orderId, orderNumber, status, closedByHand, inventoryEnabled, hasReceivableItems, emailDefaults, linkedInvoice, invoicing,
}: {
  businessId: string; orderId: string; orderNumber: string; status: PurchaseOrderStatus;
  /** Closed by hand, not by its bills covering it: it can be reopened, or cancelled while nothing is made from it. */
  closedByHand: boolean;
  inventoryEnabled: boolean; hasReceivableItems: boolean; emailDefaults: DocumentEmailDefaults;
  /** Shown when the order has exactly one bill; with more, the flow strip lists them. */
  linkedInvoice?: { id: string; invoice_number: string };
  invoicing: {
    currencyCode: string;
    minorUnit: number;
    amountsIncludeTax: boolean;
    amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown };
    hasInvoices: boolean;
  };
}) {
  const { requiresApproval } = useApprovalPolicy();
  const canApprove = useActionPermission("approve");
  const canEdit = useActionPermission("edit");
  const canCreate = useActionPermission("create");
  const canCreateInventory = useActionPermission("create", "inventory");
  const mustSubmitForApproval = requiresApproval || !canApprove;
  const b = `/b/${businessId}`;
  // Goods can still arrive once the order is billed in full (closed), while some are left to receive.
  const showReceive = (status === "issued" || status === "closed") && inventoryEnabled && hasReceivableItems && canCreateInventory;
  const billable = (status === "issued" || status === "closed") && canCreate;
  const previewBill = useCallback(
    (choice: Parameters<typeof previewPurchaseOrderBillAction>[2]) => previewPurchaseOrderBillAction(businessId, orderId, choice),
    [businessId, orderId],
  );
  // The bill form opens filled in with this part; the supplier's invoice number is entered there before saving.
  const openBill = useCallback(async (choice: { mode: string; value: string; amountIncludesVat: boolean }) => {
    const query = new URLSearchParams({ orderId, part: choice.mode });
    if (choice.mode !== "remaining") query.set("value", choice.value);
    if (choice.mode === "amount" && choice.amountIncludesVat) query.set("withVat", "1");
    return { href: `${b}/purchases/invoices/new?${query.toString()}` };
  }, [b, orderId]);

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={orderId}
      documentNumber={orderNumber}
      kind="purchase-order"
      documentType="Purchase order"
      basePath="/purchases/orders"
      editable={status === "draft" || status === "issued" || status === "closed"}
      emailDefaults={emailDefaults}
      duplicate={() => duplicatePurchaseOrderAction(businessId, orderId)}
      menuItems={["draft", "pending_approval", "issued", "closed"].includes(status) && canCreate ? (
        // A supplier's pro forma asking for an advance on this order.
        <DropdownMenuItem permission="create" asChild>
          <Link href={`/b/${businessId}/purchases/proformas/new?orderId=${orderId}`}>
            <FileClock className="size-4" /> New supplier pro forma
          </Link>
        </DropdownMenuItem>
      ) : undefined}
      close={status === "issued" ? {
        label: "Close order",
        description: "Nothing more is expected on this order. Bills and goods received stay.",
        run: () => closePurchaseOrderAction(businessId, orderId),
        success: "Purchase order closed",
      } : undefined}
      reopen={status === "closed" && closedByHand && canEdit ? { run: () => reopenPurchaseOrderAction(businessId, orderId), success: "Purchase order reopened" } : undefined}
      cancel={status === "draft" || status === "issued" || (status === "closed" && closedByHand && !invoicing.hasInvoices) ? {
        label: "Cancel order",
        description: "The order will be retained as cancelled.",
        run: () => cancelPurchaseOrderAction(businessId, orderId),
        success: "Purchase order cancelled",
      } : undefined}
      remove={deleteAction(status, "purchase order", () => deletePurchaseOrderAction(businessId, orderId))}
      // Under an approval policy (or without approve rights) a draft is submitted instead of issued.
      issue={status === "draft" && (mustSubmitForApproval ? canEdit : canApprove) ? {
        label: mustSubmitForApproval ? "Submit for approval" : "Issue order",
        icon: Send,
        permission: mustSubmitForApproval ? "edit" : "approve",
        run: () => issuePurchaseOrderAction(businessId, orderId, mustSubmitForApproval ? "submit_approval" : "issue"),
        success: (result) => (result.status === "pending_approval" ? "Purchase order submitted for approval" : "Purchase order issued"),
      } : undefined}
      // Only the current, issued revision can be revised, and only while nothing is made from it yet.
      revise={(status === "issued" || status === "closed") && !invoicing.hasInvoices && canCreate ? {
        run: async () => {
          const result = await createPurchaseOrderRevisionAction(businessId, orderId);
          return { error: result.error, id: result.orderId };
        },
        success: "New order revision created",
      } : undefined}
      makeCurrent={status === "superseded" && canEdit && canApprove ? () => makePurchaseOrderRevisionCurrentAction(businessId, orderId) : undefined}
      extraButtons={showReceive || billable ? (
        <>
          {showReceive && (
            <Button press permission="create" permissionModule="inventory" asChild variant="secondary">
              <Link href={`${b}/purchases/goods-receipts/new?orderId=${orderId}`}>
                <PackagePlus className="size-4" /> Receive goods
              </Link>
            </Button>
          )}
          {/* An order can be billed in parts while issued and, above its amount, once closed (as in Manager). */}
          {billable && <ConvertOrderDialog currencyCode={invoicing.currencyCode} minorUnit={invoicing.minorUnit} amountsIncludeTax={invoicing.amountsIncludeTax} amounts={invoicing.amounts} preview={previewBill} create={openBill} submitLabel="Continue" />}
        </>
      ) : undefined}
      linked={linkedInvoice ? { href: `${b}/purchases/invoices/${linkedInvoice.id}`, label: `Invoice: ${linkedInvoice.invoice_number}`, icon: ReceiptText } : undefined}
    />
  );
}
