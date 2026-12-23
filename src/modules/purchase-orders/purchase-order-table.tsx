"use client";

import { useMemo } from "react";
import { FileText, PackagePlus } from "lucide-react";
import { TradeDocumentTable, type TradeDocumentTableConfig } from "@/components/documents/trade-document-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { PurchaseOrderStatus } from "./purchase-order-service";

const CONFIG: TradeDocumentTableConfig = {
  kind: "purchase-order",
  basePath: "/purchases/orders",
  storageKey: "purchase-orders",
  party: "supplier",
  noun: "order",
  listName: "purchase orders",
  expectedDateLabel: "Expected",
  statusColumnId: "status",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "pending_approval", label: "Pending approval" },
    { value: "issued", label: "Issued" },
    { value: "closed", label: "Completed" },
    { value: "superseded", label: "Superseded" },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["cancelled", "superseded", "pending_approval"],
  rowLinksStatus: "issued",
  rowLinks: [
    { label: "Bill purchase order", icon: FileText, href: (row) => `/purchases/invoices/new?orderId=${row.id}` },
    { label: "New goods receipt", icon: PackagePlus, permissionModule: "goods-receipts", href: (row) => `/purchases/goods-receipts/new?orderId=${row.id}` },
  ],
  excludedFromTotal: ["cancelled", "superseded"],
  totalLabel: "Total PO value",
  countMetric: { label: "Active orders", statuses: ["issued", "draft"] },
  invoicingColumn: true,
};

export function PurchaseOrderTable({
  businessId,
  orders,
  serverSnapshot,
}: {
  businessId: string;
  orders: {
    id: string;
    order_number: string;
    revision_number?: number;
    supplier_id: string;
    supplier_name: string;
    date: string;
    expected_date: string | null;
    total_minor: number;
    currency_code: string;
    currency_minor_unit: number;
    status: PurchaseOrderStatus;
    invoicing_status?: string;
    invoiced_minor?: number;
    projectIds: string[];
    projectNames: string[];
  }[];
  serverSnapshot?: ColumnVisibility;
}) {
  const rows = useMemo(
    () =>
      orders.map((order) => ({
        id: order.id,
        number: order.order_number,
        revisionNumber: order.revision_number,
        partyId: order.supplier_id,
        partyName: order.supplier_name,
        date: order.date,
        expectedDate: order.expected_date,
        totalMinor: order.total_minor,
        currencyCode: order.currency_code,
        currencyMinorUnit: order.currency_minor_unit,
        status: order.status,
        invoicingStatus: order.invoicing_status,
        invoicedMinor: order.invoiced_minor,
        projectIds: order.projectIds,
        projectNames: order.projectNames,
      })),
    [orders],
  );
  return <TradeDocumentTable businessId={businessId} rows={rows} config={CONFIG} serverSnapshot={serverSnapshot} />;
}
