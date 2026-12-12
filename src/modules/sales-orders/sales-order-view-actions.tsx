"use client";

import { CheckCircle2, ReceiptText, ShoppingCart, Truck } from "lucide-react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { TradeDocumentViewActions } from "@/components/documents/trade-document-view-actions";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import {
  cancelSalesOrderAction,
  closeSalesOrderAction,
  createSalesOrderRevisionAction,
  deleteSalesOrderAction,
  duplicateSalesOrderAction,
  issueSalesOrderAction,
  makeSalesOrderRevisionCurrentAction,
} from "./actions";
import type { SalesOrderStatus } from "./sales-order-service";
import { ConvertOrderDialog } from "./convert-order-dialog";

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
  invoicing: { currencyCode: string; minorUnit: number; orderedMinor: number; orderTotalMinor: number; amountsIncludeTax: boolean; invoicedMinor: number; inDraftMinor: number; remainingMinor: number; hasInvoices: boolean };
}) {
  const canCreate = useActionPermission("create");
  const canEdit = useActionPermission("edit");
  const canApprove = useActionPermission("approve");
  const canCreatePurchase = useActionPermission("create", "purchases");
  const canCreateInventory = useActionPermission("create", "inventory");
  const status = documentStatus;
  const b = `/b/${businessId}`;
  const showShip = inventoryEnabled && hasDeliverableItems && status === "active" && canCreateInventory;

  return (
    <TradeDocumentViewActions
      businessId={businessId}
      documentId={orderId}
      documentNumber={orderNumber}
      kind="sales-order"
      documentType="Sales order"
      basePath="/sales/orders"
      editable={status === "draft" || status === "active"}
      emailDefaults={emailDefaults}
      duplicate={() => duplicateSalesOrderAction(businessId, orderId)}
      menuItems={
        (status === "active" || status === "completed") && canCreatePurchase ? (
          <DropdownMenuItem permission="create" permissionModule="purchases" asChild>
            <Link href={`${b}/purchases/orders/new?salesOrderId=${orderId}`}>
              <ShoppingCart className="size-4" /> Create back-to-back PO
            </Link>
          </DropdownMenuItem>
        ) : undefined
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
      extraButtons={showShip || (status === "active" && canCreate) ? (
        <>
          {showShip && (
            <Button press permission="create" permissionModule="inventory" asChild variant="secondary">
              <Link href={`${b}/sales/delivery-notes/new?orderId=${orderId}`}>
                <Truck className="size-4" /> Ship goods
              </Link>
            </Button>
          )}
          {/* An active order can take invoices until they cover it in full. */}
          {status === "active" && canCreate && <ConvertOrderDialog businessId={businessId} orderId={orderId} {...invoicing} />}
        </>
      ) : undefined}
      linked={linkedInvoice ? { href: `${b}/sales/invoices/${linkedInvoice.id}`, label: `Invoice: ${linkedInvoice.invoice_number}`, icon: ReceiptText } : undefined}
    />
  );
}
