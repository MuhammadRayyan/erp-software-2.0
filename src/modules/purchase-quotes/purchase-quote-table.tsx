"use client";

import { isPriceRequest, purchaseQuoteStatusLabel } from "@/modules/purchase-quotes/price-request";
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
  referenceLabel: "Our no.",
  statusColumnId: "documentStatus",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "sent", label: "Recorded" },
    { value: "accepted", label: "Accepted" },
    { value: "expired", label: "Expired" },
    { value: "rejected", label: statusLabel("rejected") },
    { value: "superseded", label: statusLabel("superseded") },
    { value: "cancelled", label: "Cancelled" },
  ],
  totalLabel: "Total quoted value",
  countMetric: { label: "Accepted", tone: "success" },
  otherRows: { kind: "price-request", is: isPriceRequest },
  statusText: (row) => purchaseQuoteStatusLabel(row.status, row),
};

export function PurchaseQuoteTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
