"use client";

import { useMemo } from "react";
import { FileText, PackageCheck } from "lucide-react";
import { TradeDocumentTable, type TradeDocumentTableConfig } from "@/components/documents/trade-document-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { SalesOrderStatus } from "./sales-order-service";

const CONFIG: TradeDocumentTableConfig = {
  kind: "sales-order",
  basePath: "/sales/orders",
  storageKey: "sales-orders",
  party: "customer",
  noun: "order",
  listName: "sales orders",
  expectedDateLabel: "Expected",
  statusColumnId: "documentStatus",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "active", label: "Active" },
    { value: "completed", label: "Completed" },
    { value: "superseded", label: "Superseded" },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["cancelled", "superseded"],
  rowLinksStatus: "active",
  rowLinks: [
    { label: "Create invoice", icon: FileText, href: (row) => `/sales/invoices/new?orderId=${row.id}` },
    { label: "New delivery note", icon: PackageCheck, permissionModule: "delivery-notes", href: (row) => `/sales/delivery-notes/new?orderId=${row.id}` },
  ],
  excludedFromTotal: ["cancelled", "superseded"],
  totalLabel: "Total order value",
  countMetric: { label: "Active orders", statuses: ["active", "draft"] },
  invoicingColumn: true,
};

export function SalesOrderTable({
  businessId,
  orders,
  serverSnapshot,
}: {
  businessId: string;
  orders: {
    id: string;
    order_number: string;
    revision_number?: number;
    customer_id: string;
    customer_name: string;
    date: string;
    expected_date: string | null;
    total_minor: number;
    currency_code: string;
    currency_minor_unit: number;
    documentStatus: SalesOrderStatus;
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
        partyId: order.customer_id,
        partyName: order.customer_name,
        date: order.date,
        expectedDate: order.expected_date,
        totalMinor: order.total_minor,
        currencyCode: order.currency_code,
        currencyMinorUnit: order.currency_minor_unit,
        status: order.documentStatus,
        invoicingStatus: order.invoicing_status,
        invoicedMinor: order.invoiced_minor,
        projectIds: order.projectIds,
        projectNames: order.projectNames,
      })),
    [orders],
  );
  return <TradeDocumentTable businessId={businessId} rows={rows} config={CONFIG} serverSnapshot={serverSnapshot} />;
}
