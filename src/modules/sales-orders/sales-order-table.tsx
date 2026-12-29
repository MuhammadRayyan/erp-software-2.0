"use client";

import { FileText, PackageCheck } from "lucide-react";
import { statusLabel } from "@/lib/status-label";
import { TradeDocumentTable, type TradeDocumentTableConfig, type TradeDocumentTableProps } from "@/components/documents/trade-document-table";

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
    { value: "superseded", label: statusLabel("superseded") },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["cancelled", "superseded"],
  rowLinksStatus: "active",
  rowLinks: [
    { label: "Create invoice", icon: FileText, href: (row) => `/sales/invoices/new?orderId=${row.id}` },
    { label: "New delivery note", icon: PackageCheck, permissionModule: "delivery-notes", href: (row) => `/sales/delivery-notes/new?orderId=${row.id}` },
  ],
  totalLabel: "Total order value",
  countMetric: { label: "Active orders" },
  invoicingColumn: true,
};

export function SalesOrderTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
