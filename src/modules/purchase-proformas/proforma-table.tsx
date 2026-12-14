"use client";

import { useMemo } from "react";
import Link from "@/components/ui/link";
import { TradeDocumentTable, type TradeDocumentTableConfig } from "@/components/documents/trade-document-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatMoney, minorToDecimalString } from "@/core/format";
import type { PurchaseProformaStatus } from "./proforma-service";

type Extra = { asked: number; paid: number; orderId: string | null; orderNumber: string | null; invoiceId: string | null; invoiceNumber: string | null };
const extra = (row: { extra?: Record<string, unknown> }) => row.extra as unknown as Extra;

const CONFIG: TradeDocumentTableConfig = {
  kind: "purchase-proforma",
  basePath: "/purchases/proformas",
  storageKey: "purchase-proformas",
  party: "supplier",
  noun: "pro forma",
  listName: "supplier pro formas",
  expectedDateLabel: "Valid until",
  statusColumnId: "documentStatus",
  statusOptions: [
    { value: "draft", label: "Draft" },
    { value: "sent", label: "Recorded" },
    { value: "invoiced", label: "Invoiced" },
    { value: "cancelled", label: "Cancelled" },
  ],
  lockedStatuses: ["invoiced", "cancelled"],
  rowLinksStatus: "sent",
  rowLinks: [],
  excludedFromTotal: ["cancelled"],
  totalLabel: "Amount asked",
  totalOf: (row) => extra(row).asked,
  expectedDateHidden: true,
  countMetric: { label: "Invoiced", statuses: ["invoiced"], tone: "success" },
  extraColumns: [
    {
      id: "asked",
      header: "Amount asked",
      numeric: true,
      cell: (row) => <span className="money">{formatMoney(extra(row).asked, row.currencyCode, row.currencyMinorUnit)}</span>,
      csv: (row) => minorToDecimalString(extra(row).asked, row.currencyCode, row.currencyMinorUnit),
    },
    {
      id: "paid",
      header: "Paid",
      numeric: true,
      cell: (row) => (extra(row).paid ? <span className="money">{formatMoney(extra(row).paid, row.currencyCode, row.currencyMinorUnit)}</span> : "—"),
      csv: (row) => minorToDecimalString(extra(row).paid, row.currencyCode, row.currencyMinorUnit),
    },
    {
      id: "order",
      header: "Order",
      sortValue: (row) => extra(row).orderNumber ?? "",
      cell: (row, businessId) => (extra(row).orderId ? <Link href={`/b/${businessId}/purchases/orders/${extra(row).orderId}`} className="tabular text-primary hover:underline">{extra(row).orderNumber}</Link> : "—"),
      csv: (row) => extra(row).orderNumber ?? "",
    },
    {
      id: "invoice",
      header: "Invoice",
      sortValue: (row) => extra(row).invoiceNumber ?? "",
      cell: (row, businessId) => (extra(row).invoiceId ? <Link href={`/b/${businessId}/purchases/invoices/${extra(row).invoiceId}`} className="tabular text-primary hover:underline">{extra(row).invoiceNumber}</Link> : "—"),
      csv: (row) => extra(row).invoiceNumber ?? "",
    },
  ],
};

export function PurchaseProformaTable({
  businessId,
  proformas,
  serverSnapshot,
}: {
  businessId: string;
  proformas: {
    id: string;
    proforma_number: string;
    supplier_id: string;
    supplier_name: string;
    date: string;
    expected_date: string | null;
    total_minor: number;
    request_total_minor: number;
    paid_minor: number;
    currency_code: string;
    currency_minor_unit: number;
    documentStatus: PurchaseProformaStatus;
    purchase_order_id: string | null;
    order_number: string | null;
    purchase_invoice_id: string | null;
    invoice_number: string | null;
    projectIds: string[];
    projectNames: string[];
  }[];
  serverSnapshot?: ColumnVisibility;
}) {
  const rows = useMemo(
    () =>
      proformas.map((proforma) => ({
        id: proforma.id,
        number: proforma.proforma_number,
        partyId: proforma.supplier_id,
        partyName: proforma.supplier_name,
        date: proforma.date,
        expectedDate: proforma.expected_date,
        totalMinor: proforma.total_minor,
        currencyCode: proforma.currency_code,
        currencyMinorUnit: proforma.currency_minor_unit,
        status: proforma.documentStatus,
        projectIds: proforma.projectIds,
        projectNames: proforma.projectNames,
        extra: {
          asked: proforma.request_total_minor,
          paid: proforma.paid_minor,
          orderId: proforma.purchase_order_id,
          orderNumber: proforma.order_number,
          invoiceId: proforma.purchase_invoice_id,
          invoiceNumber: proforma.invoice_number,
        } satisfies Extra,
      })),
    [proformas],
  );
  return <TradeDocumentTable businessId={businessId} rows={rows} config={CONFIG} serverSnapshot={serverSnapshot} />;
}
