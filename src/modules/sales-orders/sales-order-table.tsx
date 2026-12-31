"use client";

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
  referenceLabel: "Customer PO no.",
  statusColumnId: "documentStatus",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "active", label: "Issued" },
    { value: "completed", label: "Completed" },
    { value: "superseded", label: statusLabel("superseded") },
    { value: "cancelled", label: "Cancelled" },
  ],
  totalLabel: "Total order value",
  countMetric: { label: "Issued orders" },
  invoicingColumn: true,
};

export function SalesOrderTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
