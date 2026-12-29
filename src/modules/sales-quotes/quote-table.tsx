"use client";

import { FileText, ShoppingCart } from "lucide-react";
import { statusLabel } from "@/lib/status-label";
import { TradeDocumentTable, type TradeDocumentTableConfig, type TradeDocumentTableProps } from "@/components/documents/trade-document-table";

const CONFIG: TradeDocumentTableConfig = {
  kind: "sales-quote",
  basePath: "/sales/quotes",
  storageKey: "sales-quotes",
  party: "customer",
  noun: "quote",
  listName: "sales quotes",
  expectedDateLabel: "Valid until",
  statusColumnId: "documentStatus",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "sent", label: "Sent" },
    { value: "accepted", label: "Accepted" },
    { value: "expired", label: "Expired" },
    { value: "rejected", label: statusLabel("rejected") },
    { value: "superseded", label: statusLabel("superseded") },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["rejected", "cancelled", "superseded"],
  rowLinks: [
    { label: "Convert to order", icon: ShoppingCart, href: (row) => `/sales/orders/new?quoteId=${row.id}` },
    { label: "Convert to invoice", icon: FileText, href: (row) => `/sales/invoices/new?quoteId=${row.id}` },
  ],
  totalLabel: "Total quoted value",
  countMetric: { label: "Accepted", tone: "success" },
};

export function SalesQuoteTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
