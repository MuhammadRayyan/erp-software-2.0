"use client";

import { MARK_AS_COMPLETED, NO_LONGER_COUNTS } from "@/lib/undo-words";
import { DetourLink } from "@/components/detour-link";
import { StockDocumentMenuItem } from "@/modules/inventory/stock-document-menu-item";
import { useCallback } from "react";
import { CheckCircle2, FileClock } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { deleteAction, TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import {
  cancelSalesOrderAction,
  closeSalesOrderAction,
  reopenSalesOrderAction,
  convertSalesOrderToInvoiceAction,
  previewSalesOrderInvoiceAction,
  createSalesOrderRevisionAction,
  deleteSalesOrderAction,
  duplicateSalesOrderAction,
  issueSalesOrderAction,
  makeSalesOrderRevisionCurrentAction,
} from "./actions";
import type { SalesOrderStatus } from "./sales-order-service";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown } from "@/modules/documents/engine/order-invoicing-math";
import { saveAnswer } from "@/lib/action-result";

export function SalesOrderViewActions({
  businessId, orderId, orderNumber, documentStatus, state, emailDefaults, invoicing,
}: {
  businessId: string;
  orderId: string;
  orderNumber: string;
  documentStatus: SalesOrderStatus;
  /** Its revisions and the way back; closed by hand it can also be cancelled while nothing is made from it. */
  state: Pick<TradeDocumentState, "draftRevision" | "revisable" | "reopen" | "cancelBlock">;
  emailDefaults: DocumentEmailDefaults;
  /** Shown only when the order has exactly one invoice; with more, the page lists them. */
  /** Net of VAT, in the order's currency. */
  invoicing: { currencyCode: string; minorUnit: number; amountsIncludeTax: boolean; amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown }; hasInvoices: boolean };
}) {
  const canCreate = useActionPermission("create");
  const canEdit = useActionPermission("edit");
  const canApprove = useActionPermission("approve");
  const status = documentStatus;
  const b = `/b/${businessId}`;
  // Goods can still be shipped once the order is invoiced in full (completed), while some are left to deliver.
  const previewInvoice = useCallback(
    (choice: Parameters<typeof previewSalesOrderInvoiceAction>[2]) => previewSalesOrderInvoiceAction(businessId, orderId, choice),
    [businessId, orderId],
  );
  const createInvoice = useCallback(async (choice: Parameters<typeof convertSalesOrderToInvoiceAction>[2]) => {
    const result = await saveAnswer(convertSalesOrderToInvoiceAction(businessId, orderId, choice));
    return { error: result.error, href: result.invoiceId ? `/b/${businessId}/sales/invoices/${result.invoiceId}` : undefined };
  }, [businessId, orderId]);

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={orderId}
      documentNumber={orderNumber}
      kind="sales-order"
      basePath="/sales/orders"
      status={status}
      editable={status === "draft" || status === "active" || status === "completed"}
      emailDefaults={emailDefaults}
      duplicate={() => duplicateSalesOrderAction(businessId, orderId)}
      menuItems={
        <>
          {(status === "active" || status === "completed") && <StockDocumentMenuItem kind="delivery-note" businessId={businessId} source={{ orderId }} />}
          {/* A pro forma asks for an advance on the order before the tax invoice. */}
          {(status === "draft" || status === "active" || status === "completed") && canCreate && (
            <DropdownMenuItem permission="create" asChild>
              <DetourLink back="cancel" href={`${b}/sales/proformas/new?orderId=${orderId}`}>
                <FileClock className="size-4" /> New pro forma invoice
              </DetourLink>
            </DropdownMenuItem>
          )}
        </>
      }
      close={status === "active" ? {
        label: MARK_AS_COMPLETED,
        description: "Nothing more is expected on this order. Invoices already made stay.",
        run: () => closeSalesOrderAction(businessId, orderId),
        success: "Sales order completed",
      } : undefined}
      reopen={state.reopen && canEdit ? { run: () => reopenSalesOrderAction(businessId, orderId), success: "Sales order reopened", permission: status === "cancelled" && state.reopen === "issued" ? "approve" : "edit" } : undefined}
      cancel={(status === "draft" && !state.draftRevision) || status === "active" || (status === "completed" && state.reopen && !invoicing.hasInvoices) ? {
        label: "Cancel order",
        description: NO_LONGER_COUNTS,
        run: () => cancelSalesOrderAction(businessId, orderId),
        success: "Sales order cancelled",
      } : undefined}
      cancelBlock={state.cancelBlock}
      remove={deleteAction(status, "sales order", () => deleteSalesOrderAction(businessId, orderId))}
      issue={status === "draft" && canApprove ? {
        label: "Issue order",
        icon: CheckCircle2,
        permission: "approve",
        run: () => issueSalesOrderAction(businessId, orderId),
        success: () => "Sales order issued",
      } : undefined}
      // Only the current, issued revision can be revised, and only while nothing is made from it yet; after that the order is edited.
      revise={(status === "active" || status === "completed") && state.revisable && canCreate ? {
        run: async () => {
          const result = await saveAnswer(createSalesOrderRevisionAction(businessId, orderId));
          return { error: result.error, id: result.orderId };
        },
        success: "New order revision created",
      } : undefined}
      makeCurrent={status === "superseded" && canEdit && canApprove ? () => makeSalesOrderRevisionCurrentAction(businessId, orderId) : undefined}
      // An order can take invoices while active and, above its amount, once completed (as in Manager).
      extraButtons={(status === "active" || status === "completed") && canCreate ? (
        <ConvertOrderDialog currencyCode={invoicing.currencyCode} minorUnit={invoicing.minorUnit} amountsIncludeTax={invoicing.amountsIncludeTax} amounts={invoicing.amounts} preview={previewInvoice} create={createInvoice} successMessage="Sales invoice created" />
      ) : undefined}
    />
  );
}
