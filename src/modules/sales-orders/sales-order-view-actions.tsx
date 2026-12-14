"use client";

import { useCallback } from "react";
import { CheckCircle2, FileClock, ReceiptText, ShoppingCart, Truck } from "lucide-react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import {
  cancelSalesOrderAction,
  closeSalesOrderAction,
  convertSalesOrderToInvoiceAction,
  previewSalesOrderInvoiceAction,
  createSalesOrderRevisionAction,
  deleteSalesOrderAction,
  duplicateSalesOrderAction,
  issueSalesOrderAction,
  makeSalesOrderRevisionCurrentAction,
} from "./actions";
import type { SalesOrderStatus } from "./sales-order-service";
import { ConvertOrderDialog } from "@/components/documents/convert-order-dialog";
import type { AmountBreakdown } from "@/modules/documents/engine/order-invoicing-math";

export function SalesOrderViewActions({
  businessId, orderId, orderNumber, documentStatus, inventoryEnabled, hasDeliverableItems, emailDefaults, linkedInvoice, invoicing,
}: {
  businessId: string;
  orderId: string;
  orderNumber: string;
  documentStatus: SalesOrderStatus;
  inventoryEnabled: boolean;
  hasDeliverableItems: boolean;
  emailDefaults: DocumentEmailDefaults;
  /** Shown only when the order has exactly one invoice; with more, the page lists them. */
  linkedInvoice?: { id: string; invoice_number: string };
  /** Net of VAT, in the order's currency. */
  invoicing: { currencyCode: string; minorUnit: number; amountsIncludeTax: boolean; amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown }; hasInvoices: boolean };
}) {
  const canCreate = useActionPermission("create");
  const canEdit = useActionPermission("edit");
  const canApprove = useActionPermission("approve");
  const canCreatePurchase = useActionPermission("create", "purchases");
  const canCreateInventory = useActionPermission("create", "inventory");
  const status = documentStatus;
  const b = `/b/${businessId}`;
  // Goods can still be shipped once the order is invoiced in full (completed), while some are left to deliver.
  const showShip = inventoryEnabled && hasDeliverableItems && (status === "active" || status === "completed") && canCreateInventory;
  const previewInvoice = useCallback(
    (choice: Parameters<typeof previewSalesOrderInvoiceAction>[2]) => previewSalesOrderInvoiceAction(businessId, orderId, choice),
    [businessId, orderId],
  );
  const createInvoice = useCallback(async (choice: Parameters<typeof convertSalesOrderToInvoiceAction>[2]) => {
    const result = await convertSalesOrderToInvoiceAction(businessId, orderId, choice);
    return { error: result.error, href: result.invoiceId ? `/b/${businessId}/sales/invoices/${result.invoiceId}` : undefined };
  }, [businessId, orderId]);

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={orderId}
      documentNumber={orderNumber}
      kind="sales-order"
      documentType="Sales order"
      basePath="/sales/orders"
      editable={status === "draft" || status === "active" || status === "completed"}
      emailDefaults={emailDefaults}
      duplicate={() => duplicateSalesOrderAction(businessId, orderId)}
      menuItems={
        <>
          {/* A pro forma asks for an advance on the order before the tax invoice. */}
          {(status === "draft" || status === "active" || status === "completed") && canCreate && (
            <DropdownMenuItem permission="create" asChild>
              <Link href={`${b}/sales/proformas/new?orderId=${orderId}`}>
                <FileClock className="size-4" /> New pro forma invoice
              </Link>
            </DropdownMenuItem>
          )}
          {(status === "active" || status === "completed") && canCreatePurchase && (
            <DropdownMenuItem permission="create" permissionModule="purchases" asChild>
              <Link href={`${b}/purchases/orders/new?salesOrderId=${orderId}`}>
                <ShoppingCart className="size-4" /> Create back-to-back PO
              </Link>
            </DropdownMenuItem>
          )}
        </>
      }
      close={status === "active" ? {
        label: "Close order",
        description: "The order remains available for history.",
        run: () => closeSalesOrderAction(businessId, orderId),
        success: "Sales order closed",
      } : undefined}
      cancel={status === "draft" || status === "active" ? {
        label: "Cancel order",
        description: "The order will be retained as cancelled.",
        run: () => cancelSalesOrderAction(businessId, orderId),
        success: "Sales order cancelled",
      } : undefined}
      deleteDraft={status === "draft" ? {
        description: "This permanently removes the draft sales order.",
        run: () => deleteSalesOrderAction(businessId, orderId),
        success: "Draft sales order deleted",
      } : undefined}
      issue={status === "draft" && canApprove ? {
        label: "Activate order",
        icon: CheckCircle2,
        permission: "approve",
        run: () => issueSalesOrderAction(businessId, orderId),
        success: () => "Sales order activated",
      } : undefined}
      // Only the current, issued revision can be revised, and only while nothing is made from it yet.
      revise={(status === "active" || status === "completed") && !invoicing.hasInvoices && canCreate ? {
        run: async () => {
          const result = await createSalesOrderRevisionAction(businessId, orderId);
          return { error: result.error, id: result.orderId };
        },
        success: "New order revision created",
      } : undefined}
      makeCurrent={status === "superseded" && canEdit && canApprove ? () => makeSalesOrderRevisionCurrentAction(businessId, orderId) : undefined}
      extraButtons={showShip || ((status === "active" || status === "completed") && canCreate) ? (
        <>
          {showShip && (
            <Button press permission="create" permissionModule="inventory" asChild variant="secondary">
              <Link href={`${b}/sales/delivery-notes/new?orderId=${orderId}`}>
                <Truck className="size-4" /> Ship goods
              </Link>
            </Button>
          )}
          {/* An order can take invoices while active and, above its amount, once completed (as in Manager). */}
          {(status === "active" || status === "completed") && canCreate && <ConvertOrderDialog currencyCode={invoicing.currencyCode} minorUnit={invoicing.minorUnit} amountsIncludeTax={invoicing.amountsIncludeTax} amounts={invoicing.amounts} preview={previewInvoice} create={createInvoice} successMessage="Sales invoice created" />}
        </>
      ) : undefined}
      linked={linkedInvoice ? { href: `${b}/sales/invoices/${linkedInvoice.id}`, label: `Invoice: ${linkedInvoice.invoice_number}`, icon: ReceiptText } : undefined}
    />
  );
}
