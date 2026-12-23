"use client";

import Link from "@/components/ui/link";
import { TradeDocumentTable, type TradeDocumentTableConfig, type TradeDocumentTableProps } from "@/components/documents/trade-document-table";
import { formatMoney, minorToDecimalString } from "@/core/format";

type Extra = { asked: number; orderId: string | null; orderNumber: string | null; invoiceId: string | null; invoiceNumber: string | null };
const extra = (row: { extra?: Record<string, unknown> }) => row.extra as unknown as Extra;

const CONFIG: TradeDocumentTableConfig = {
  kind: "sales-proforma",
  basePath: "/sales/proformas",
  storageKey: "sales-proformas",
  party: "customer",
  noun: "pro forma",
  listName: "pro forma invoices",
  expectedDateLabel: "Valid until",
  statusColumnId: "documentStatus",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "sent", label: "Sent" },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["cancelled"],
  rowLinksStatus: "sent",
  rowLinks: [],
  totalLabel: "Amount asked",
  expectedDateHidden: true,
  extraColumns: [
    {
      id: "asked",
      header: "Amount asked",
      numeric: true,
      cell: (row) => <span className="money">{formatMoney(extra(row).asked, row.currencyCode, row.currencyMinorUnit)}</span>,
      csv: (row) => minorToDecimalString(extra(row).asked, row.currencyCode, row.currencyMinorUnit),
    },
    {
      id: "order",
      header: "Order",
      cell: (row, businessId) => (extra(row).orderId ? <Link href={`/b/${businessId}/sales/orders/${extra(row).orderId}`} className="tabular text-primary hover:underline">{extra(row).orderNumber}</Link> : "—"),
      csv: (row) => extra(row).orderNumber ?? "",
    },
    {
      id: "invoice",
      header: "Invoice",
      cell: (row, businessId) => (extra(row).invoiceId ? <Link href={`/b/${businessId}/sales/invoices/${extra(row).invoiceId}`} className="tabular text-primary hover:underline">{extra(row).invoiceNumber}</Link> : "—"),
      csv: (row) => extra(row).invoiceNumber ?? "",
    },
  ],
};

export function SalesProformaTable(props: TradeDocumentTableProps) {
  return <TradeDocumentTable config={CONFIG} {...props} />;
}
