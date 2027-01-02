"use client";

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
  referenceLabel: "Supplier reference",
  statusColumnId: "status",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "issued", label: "Issued" },
    { value: "closed", label: "Completed" },
    { value: "superseded", label: statusLabel("superseded") },
    { value: "cancelled", label: "Cancelled" },
  ],
  totalLabel: "Total PO value",
  countMetric: { label: "Active orders" },
  invoicingColumn: true,
};

export function PurchaseOrderTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
