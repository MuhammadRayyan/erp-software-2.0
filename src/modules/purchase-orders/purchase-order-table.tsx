"use client";

import { FileText, PackagePlus } from "lucide-react";
import { statusLabel } from "@/lib/status-label";
import { TradeDocumentTable, type TradeDocumentTableConfig, type TradeDocumentTableProps } from "@/components/documents/trade-document-table";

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
    { value: "superseded", label: statusLabel("superseded") },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["cancelled", "superseded", "pending_approval"],
  rowLinksStatus: "issued",
  rowLinks: [
    { label: "New purchase invoice", icon: FileText, href: (row) => `/purchases/invoices/new?orderId=${row.id}` },
    { label: "New goods receipt", icon: PackagePlus, permissionModule: "goods-receipts", href: (row) => `/purchases/goods-receipts/new?orderId=${row.id}` },
  ],
  totalLabel: "Total PO value",
  countMetric: { label: "Active orders" },
  invoicingColumn: true,
};

export function PurchaseOrderTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
