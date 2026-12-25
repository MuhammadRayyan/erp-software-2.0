"use client";

import { ShoppingCart } from "lucide-react";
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
    { value: "rejected", label: "Rejected" },
    { value: "superseded", label: "Superseded" },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["accepted", "rejected", "cancelled", "superseded"],
  rowLinksStatus: "sent",
  rowLinks: [{ label: "Convert to purchase order", icon: ShoppingCart, href: (row) => `/purchases/orders/new?quoteId=${row.id}` }],
  totalLabel: "Total quoted value",
  countMetric: { label: "Accepted", tone: "success" },
};

export function PurchaseQuoteTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
