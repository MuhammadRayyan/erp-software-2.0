"use client";

import { useMemo, type ReactNode } from "react";
import { BookOpenText } from "lucide-react";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { InvoiceListTable, type InvoiceListRow, type InvoiceListTableConfig } from "@/components/documents/invoice-list-table";
import type { PurchaseInvoiceStatus, PurchasePaymentStatus } from "./purchase-invoice-service";
import type { InvoiceListSummary } from "@/modules/shared/list-query-helpers";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { batchPostPurchaseInvoicesAction, batchVoidPurchaseInvoicesAction, batchDeletePurchaseInvoicesAction } from "./actions";

type Row = {
  id: string;
  internal_number: string;
  supplier_id: string;
  supplier_name: string;
  supplier_invoice_number: string;
  invoice_date: string;
  due_date: string;
  total_minor: number;
  balanceMinor: number;
  currency_code: string;
  currency_minor_unit: number;
  document_status: PurchaseInvoiceStatus;
  paymentStatus: PurchasePaymentStatus | null;
  projectIds: string[];
  projectNames: string[];
};

// Columns a user can toggle off are the ones with a `label`. The "Bill" +
// "Supplier" columns stay always-on — they're the primary identifier and link
// target. Column ids are kept so saved column choices and sort links apply.
const CONFIG: InvoiceListTableConfig = {
  party: "supplier",
  basePath: "/purchases/invoices",
  storageKey: "purchase-invoices",
  pdfKind: "purchase-invoice",
  zipFilePrefix: "purchase-bills-batch",
  noun: { one: "bill", many: "bills", title: "Bill" },
  listName: "purchase invoices",
  minWidth: "min-w-table-md",
  noResultsMessage: "No purchase invoices match",
  columns: {
    number: { id: "internal_number", header: "Bill" },
    party: { id: "supplier_name", header: "Supplier", wrap: true },
    reference: { id: "supplierInvoice", header: "Supplier invoice", label: "Supplier invoice #", csvHeader: "Supplier Invoice" },
    date: { id: "date", header: "Date", label: "Date" },
    due: { id: "due", header: "Due", label: "Due" },
    total: { id: "total", header: "Total", label: "Total" },
    balance: { id: "balance", header: "Balance", label: "Balance" },
    payment: { id: "payment", header: "Payment", label: "Payment" },
    document: { id: "document", header: "Document", label: "Document" },
  },
  renderPaymentStatus: (status) => (status ? <StatusBadge status={status} /> : "—"),
  renderDocumentStatus: (status) => <StatusBadge status={status} />,
  statusFilterLabel: (token) => (token === "payment:open" ? "Open (All Unsettled)" : statusLabel(token.split(":")[1] ?? "")),
  payment: { kind: "payment", label: "Record Payment" },
  rowLinks: [{ label: "Debit Note", icon: BookOpenText, href: (row) => `/purchases/debit-notes/new?invoiceId=${row.id}` }],
  totals: { totalLabel: "Total Billed", balanceLabel: "Balance Payable", overdueValue: (count) => `${count} bills` },
  postedToast: (count) => `Successfully posted ${count} ${count === 1 ? "bill" : "bills"}.`,
  voidDialog: {
    title: "Void Selected Bills",
    description:
      "Posted bills among the selection will have their General Ledger entries reversed. Drafts are not affected (delete them separately). Bills with payment allocations cannot be voided.",
    confirmLabel: "Void Bills",
    itemLabel: "purchase bills",
  },
  deleteDialog: {
    title: "Delete Draft Bills",
    description: "Are you sure you want to permanently delete the selected draft purchase bills? This action cannot be undone.",
    itemLabel: "draft bills",
  },
  actions: { post: batchPostPurchaseInvoicesAction, void: batchVoidPurchaseInvoicesAction, delete: batchDeletePurchaseInvoicesAction },
};

export function PurchaseInvoiceTable({
  businessId,
  invoices,
  summary,
  supplierOptions = [],
  projectOptions = [],
  serverSnapshot,
  footer,
}: {
  businessId: string;
  invoices: Row[];
  summary: InvoiceListSummary;
  supplierOptions?: Array<[string, string]>;
  projectOptions?: Array<[string, string]>;
  /** Server-loaded snapshot for the "purchase-invoices" storage key. */
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  const rows = useMemo(
    (): InvoiceListRow[] =>
      invoices.map((bill) => ({
        id: bill.id,
        number: bill.internal_number,
        partyName: bill.supplier_name,
        reference: bill.supplier_invoice_number,
        date: bill.invoice_date,
        dueDate: bill.due_date,
        totalMinor: bill.total_minor,
        balanceMinor: bill.balanceMinor,
        currencyCode: bill.currency_code,
        currencyMinorUnit: bill.currency_minor_unit,
        documentStatus: bill.document_status,
        paymentStatus: bill.paymentStatus,
      })),
    [invoices],
  );

  return (
    <InvoiceListTable
      businessId={businessId}
      rows={rows}
      config={CONFIG}
      summary={summary}
      partyOptions={supplierOptions}
      projectOptions={projectOptions}
      serverSnapshot={serverSnapshot}
      footer={footer}
    />
  );
}
