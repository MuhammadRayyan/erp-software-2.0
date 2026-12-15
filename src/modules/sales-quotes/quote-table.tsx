"use client";

import { useMemo } from "react";
import { FileText, ShoppingCart } from "lucide-react";
import { TradeDocumentTable, type TradeDocumentTableConfig } from "@/components/documents/trade-document-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { SalesQuoteStatus } from "./quote-service";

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
    { value: "rejected", label: "Rejected" },
    { value: "superseded", label: "Superseded" },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["accepted", "rejected", "cancelled", "superseded"],
  rowLinksStatus: "sent",
  rowLinks: [
    { label: "Convert to order", icon: ShoppingCart, href: (row) => `/sales/orders/new?quoteId=${row.id}` },
    { label: "Convert to invoice", icon: FileText, href: (row) => `/sales/invoices/new?quoteId=${row.id}` },
  ],
  excludedFromTotal: ["cancelled", "superseded", "rejected"],
  totalLabel: "Total quoted value",
  countMetric: { label: "Accepted", statuses: ["accepted"], tone: "success" },
};

export function SalesQuoteTable({
  businessId,
  quotes,
  serverSnapshot,
}: {
  businessId: string;
  quotes: {
    id: string;
    quote_number: string;
    revision_number?: number;
    customer_id: string;
    customer_name: string;
    date: string;
    expected_date: string | null;
    total_minor: number;
    currency_code: string;
    currency_minor_unit: number;
    documentStatus: SalesQuoteStatus;
    projectIds: string[];
    projectNames: string[];
  }[];
  serverSnapshot?: ColumnVisibility;
}) {
  const rows = useMemo(
    () =>
      quotes.map((quote) => ({
        id: quote.id,
        number: quote.quote_number,
        revisionNumber: quote.revision_number,
        partyId: quote.customer_id,
        partyName: quote.customer_name,
        date: quote.date,
        expectedDate: quote.expected_date,
        totalMinor: quote.total_minor,
        currencyCode: quote.currency_code,
        currencyMinorUnit: quote.currency_minor_unit,
        status: quote.documentStatus,
        projectIds: quote.projectIds,
        projectNames: quote.projectNames,
      })),
    [quotes],
  );
  return <TradeDocumentTable businessId={businessId} rows={rows} config={CONFIG} serverSnapshot={serverSnapshot} />;
}
