"use client";

import { MARK_AS_COMPLETED, NO_LONGER_COUNTS } from "@/lib/undo-words";
import { DetourLink } from "@/components/detour-link";
import { StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { useCallback } from "react";
import { FileClock, Send } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission, useSubmitsForApproval } from "@/components/permissions-provider";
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
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown } from "@/modules/documents/engine/order-invoicing-math";
import { saveAnswer } from "@/lib/action-result";

export function PurchaseOrderViewActions({
  businessId, orderId, orderNumber, status, state, emailDefaults, invoicing,
}: {
  businessId: string; orderId: string; orderNumber: string; status: PurchaseOrderStatus;
  /** Its revisions and the way back; closed by hand it can also be cancelled while nothing is made from it. */
  state: Pick<TradeDocumentState, "draftRevision" | "revisable" | "reopen" | "cancelBlock">;
  emailDefaults: DocumentEmailDefaults;
  /** Shown when the order has exactly one bill; with more, the flow strip lists them. */
  invoicing: {
    currencyCode: string;
    minorUnit: number;
    amountsIncludeTax: boolean;
    amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown };
    hasInvoices: boolean;
  };
}) {
  const canApprove = useActionPermission("approve");
  const canEdit = useActionPermission("edit");
  const canCreate = useActionPermission("create");
  const mustSubmitForApproval = useSubmitsForApproval(canApprove);
  const b = `/b/${businessId}`;
  // Goods can still arrive once the order is billed in full (closed), while some are left to receive.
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
      basePath="/purchases/orders"
      status={status}
      editable={status === "draft" || status === "issued" || status === "closed"}
      emailDefaults={emailDefaults}
      duplicate={() => duplicatePurchaseOrderAction(businessId, orderId)}
      menuItems={<>
        {(status === "issued" || status === "closed") && <StockDocumentMenuItem kind="goods-receipt" businessId={businessId} source={{ orderId }} />}
        {/* A supplier's pro forma asking for an advance on this order. */}
        {["draft", "pending_approval", "issued", "closed"].includes(status) && canCreate && <DropdownMenuItem permission="create" asChild>
          <DetourLink back="cancel" href={`/b/${businessId}/purchases/proformas/new?orderId=${orderId}`}>
            <FileClock className="size-4" /> New supplier pro forma
          </DetourLink>
        </DropdownMenuItem>}
      </>}
      close={status === "issued" ? {
        label: MARK_AS_COMPLETED,
        description: "Nothing more is expected on this order. Purchase invoices and goods received stay.",
        run: () => closePurchaseOrderAction(businessId, orderId),
        success: "Purchase order completed",
      } : undefined}
      reopen={state.reopen && canEdit ? { run: () => reopenPurchaseOrderAction(businessId, orderId), success: "Purchase order reopened", permission: status === "cancelled" && state.reopen === "issued" ? "approve" : "edit" } : undefined}
      cancel={(status === "draft" && !state.draftRevision) || status === "issued" || (status === "closed" && state.reopen && !invoicing.hasInvoices) ? {
        label: "Cancel order",
        description: NO_LONGER_COUNTS,
        run: () => cancelPurchaseOrderAction(businessId, orderId),
        success: "Purchase order cancelled",
      } : undefined}
      cancelBlock={state.cancelBlock}
      remove={deleteAction(status, "purchase order", () => deletePurchaseOrderAction(businessId, orderId))}
      // Under an approval policy (or without approve rights) a draft is submitted instead of issued.
      issue={status === "draft" && (mustSubmitForApproval ? canEdit : canApprove) ? {
        label: mustSubmitForApproval ? "Submit for approval" : "Issue order",
        icon: Send,
        permission: mustSubmitForApproval ? "edit" : "approve",
        run: () => issuePurchaseOrderAction(businessId, orderId, mustSubmitForApproval ? "submit_approval" : "issue"),
        success: (result) => (result.status === "pending_approval" ? "Purchase order submitted for approval" : "Purchase order issued"),
      } : undefined}
      // Only the current, issued revision can be revised, and only while nothing is made from it yet; after that the order is edited.
      revise={(status === "issued" || status === "closed") && state.revisable && canCreate ? {
        run: async () => {
          const result = await saveAnswer(createPurchaseOrderRevisionAction(businessId, orderId));
          return { error: result.error, id: result.orderId };
        },
        success: "New order revision created",
      } : undefined}
      makeCurrent={status === "superseded" && canEdit && canApprove ? () => makePurchaseOrderRevisionCurrentAction(businessId, orderId) : undefined}
      // An order can be billed in parts while issued and, above its amount, once closed (as in Manager).
      extraButtons={billable ? (
        <ConvertOrderDialog currencyCode={invoicing.currencyCode} minorUnit={invoicing.minorUnit} amountsIncludeTax={invoicing.amountsIncludeTax} amounts={invoicing.amounts} preview={previewBill} create={openBill} submitLabel="Continue" />
      ) : undefined}
    />
  );
}
