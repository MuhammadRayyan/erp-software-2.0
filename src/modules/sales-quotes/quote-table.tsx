"use client";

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
  referenceLabel: "Customer reference",
  statusColumnId: "documentStatus",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "sent", label: "Issued" },
    { value: "accepted", label: "Accepted" },
    { value: "expired", label: "Expired" },
    { value: "rejected", label: statusLabel("rejected") },
    { value: "superseded", label: statusLabel("superseded") },
    { value: "cancelled", label: "Cancelled" },
  ],
  totalLabel: "Total quoted value",
  countMetric: { label: "Accepted", tone: "success" },
};

export function SalesQuoteTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
