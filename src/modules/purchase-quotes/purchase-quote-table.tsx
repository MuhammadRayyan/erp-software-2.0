"use client";

import { ShoppingCart } from "lucide-react";
import { statusLabel } from "@/lib/status-label";
import { TradeDocumentTable, type TradeDocumentTableConfig, type TradeDocumentTableProps } from "@/components/documents/trade-document-table";

const CONFIG: TradeDocumentTableConfig = {
  kind: "purchase-quote",
  basePath: "/purchases/quotes",
  storageKey: "purchase-quotes",
  party: "supplier",
  noun: "quote",
  listName: "purchase quotes",
  expectedDateLabel: "Valid until",
  statusColumnId: "documentStatus",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "sent", label: "Issued / sent" },
    { value: "accepted", label: "Accepted" },
    { value: "expired", label: "Expired" },
    { value: "rejected", label: statusLabel("rejected") },
    { value: "superseded", label: statusLabel("superseded") },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["rejected", "cancelled", "superseded"],
  rowLinks: [{ label: "Convert to purchase order", icon: ShoppingCart, href: (row) => `/purchases/orders/new?quoteId=${row.id}` }],
  totalLabel: "Total quoted value",
  countMetric: { label: "Accepted", tone: "success" },
};

export function PurchaseQuoteTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
