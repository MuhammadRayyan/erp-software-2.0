"use client";

import { isDraftNumber } from "@/lib/document-name";
import { purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { CANCEL_OR_CORRECT, VOID } from "@/lib/undo-words";
import { useMemo, type ReactNode } from "react";
import { countLabel } from "@/core/format";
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
  cancelledWithNote?: boolean;
  purchase_order_id?: string | null;
  order_number?: string | null;
  projectIds: string[];
  projectNames: string[];
};

// Columns a user can toggle off are the ones with a `label`. The "Invoice" +
// "Supplier" columns stay always-on — they're the primary identifier and link
// target. Column ids are kept so saved column choices and sort links apply.
const CONFIG: InvoiceListTableConfig = {
  party: "supplier",
  basePath: "/purchases/invoices",
  storageKey: "purchase-invoices",
  pdfKind: "purchase-invoice",
  zipFilePrefix: "purchase-invoices-batch",
  noun: { one: "purchase invoice", many: "purchase invoices", title: "Invoice" },
  listName: "purchase invoices",
  minWidth: "min-w-table-xl",
  noResultsMessage: "No purchase invoices match",
  columns: {
    number: { id: "internal_number", header: "Invoice" },
    party: { id: "supplier_name", header: "Supplier" },
    reference: { id: "ourNumber", header: "Our no.", label: "Our no.", csvHeader: "Our No.", hidden: true },
    order: { id: "orderNumber", header: "Order", label: "Order", csvHeader: "Purchase Order", basePath: "/purchases/orders" },
    date: { id: "date", header: "Date", label: "Date" },
    due: { id: "due", header: "Due", label: "Due" },
    total: { id: "total", header: "Total", label: "Total" },
    balance: { id: "balance", header: "Balance", label: "Balance" },
    payment: { id: "payment", header: "Status", label: "Status" },
    document: { id: "document", header: "Document status", label: "Document status" },
  },
  renderPaymentStatus: (status) => <StatusBadge status={status} />,
  renderDocumentStatus: (status) => <StatusBadge status={status} />,
  statusFilterLabel: (token) => (token === "payment:open" ? "Open (all unsettled)" : statusLabel(token.split(":")[1] ?? "")),
  payment: { kind: "payment" },
  totals: { totalLabel: "Total billed", balanceLabel: "Balance payable", overdueValue: (count) => String(count) },
  postedToast: (count) => `Posted ${countLabel(count, "purchase invoice")}`,
  voidDialog: {
    title: "Void selected purchase invoices",
    description:
      `They stay in the list and no longer count. Drafts are not affected; delete them separately. For those that were paid, use ${CANCEL_OR_CORRECT} on the purchase invoice.`,
    confirmLabel: `${VOID} purchase invoices`,
    itemLabel: "purchase invoices",
  },
  deleteDialog: {
    title: "Delete draft purchase invoices",
    description: "Are you sure you want to permanently delete the selected draft purchase invoices? This action cannot be undone.",
    itemLabel: "draft purchase invoices",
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
        number: purchaseDocumentName({ supplierInvoiceNumber: bill.supplier_invoice_number, internalNumber: bill.internal_number }),
        partyId: bill.supplier_id,
        partyName: bill.supplier_name,
        reference: isDraftNumber(bill.internal_number) ? "" : bill.internal_number,
        date: bill.invoice_date,
        dueDate: bill.due_date,
        totalMinor: bill.total_minor,
        balanceMinor: bill.balanceMinor,
        currencyCode: bill.currency_code,
        currencyMinorUnit: bill.currency_minor_unit,
        documentStatus: bill.document_status,
        paymentStatus: bill.paymentStatus,
        cancelledWithNote: bill.cancelledWithNote,
        orderId: bill.purchase_order_id,
        orderNumber: bill.order_number,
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
