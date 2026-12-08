"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  InvoiceListTable,
  type InvoiceListExtraColumn,
  type InvoiceListRow,
  type InvoiceListTableConfig,
} from "@/components/documents/invoice-list-table";
import { formatCustomFieldValue, type CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import { DocumentStatusBadge, PaymentStatusBadge } from "./invoice-status";
import type { DocumentStatus, PaymentStatus } from "./invoice-service";
import type { InvoiceListSummary } from "@/modules/shared/list-query-helpers";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { batchPostInvoicesAction, batchVoidInvoicesAction, batchDeleteInvoicesAction } from "./actions";
import { BatchEmailModal } from "./batch-email-modal";
import type { EInvoiceStatus } from "@/modules/einvoicing/outbox/document-service";
import { EInvoiceListCell, eInvoiceLocksSource } from "@/modules/einvoicing/ui/status";

export type InvoiceRow = {
  id: string;
  invoiceNumber: string;
  customerId: string;
  customerName: string;
  customerEmail?: string | null;
  invoiceDate: string;
  dueDate: string;
  totalMinor: number;
  balanceMinor: number;
  currencyCode: string;
  currencyMinorUnit: number;
  documentStatus: DocumentStatus;
  paymentStatus: PaymentStatus | null;
  projectIds: string[];
  projectNames: string[];
};

const filterLabels: Record<string, string> = {
  "document:draft": "Draft",
  "document:pending_approval": "Pending Approval",
  "document:posted": "Posted",
  "document:void": "Void",
  "payment:open": "Open (All Unsettled)",
  "payment:unpaid": "Unpaid",
  "payment:partially_paid": "Partially paid",
  "payment:paid": "Paid",
  "payment:overdue": "Overdue",
};

const CONFIG: InvoiceListTableConfig = {
  party: "customer",
  basePath: "/sales/invoices",
  storageKey: "sales-invoices",
  pdfKind: "sales-invoice",
  zipFilePrefix: "sales-invoices-batch",
  noun: { one: "invoice", many: "invoices", title: "Invoice" },
  listName: "invoices",
  dateFormat: { day: "2-digit", month: "short", year: "numeric" },
  minWidth: "min-w-table-2xl",
  noResultsMessage: "No invoices match these filters",
  noResultsSubtext: "Try a different invoice number, customer, date range, or status.",
  columns: {
    number: { id: "invoiceNumber", header: "Invoice" },
    party: { id: "customerName", header: "Customer" },
    date: { id: "invoiceDate", header: "Invoice Date" },
    due: { id: "dueDate", header: "Due Date", label: "Due date" },
    total: { id: "totalMinor", header: "Total" },
    balance: { id: "balanceMinor", header: "Balance", label: "Balance" },
    payment: { id: "paymentStatus", header: "Payment Status", label: "Payment status" },
    document: { id: "documentStatus", header: "Document Status", label: "Document status" },
  },
  renderPaymentStatus: (status) =>
    status ? <PaymentStatusBadge status={status as PaymentStatus} /> : <span className="text-muted-foreground">—</span>,
  renderDocumentStatus: (status) => <DocumentStatusBadge status={status as DocumentStatus} />,
  statusFilterLabel: (token) => filterLabels[token] ?? token,
  payment: { kind: "receipt", label: "Record Receipt" },
  totals: { totalLabel: "Total Invoiced", balanceLabel: "Balance Due", overdueValue: (count) => `${count} overdue` },
  postedToast: (count) => `Posted ${count} draft ${count === 1 ? "invoice" : "invoices"} to the General Ledger.`,
  voidDialog: {
    title: "Void Selected Invoices",
    description:
      "Posted invoices among the selection will have their General Ledger entries and tax records reversed. Drafts are not affected (delete them separately). Invoices with payment allocations cannot be voided.",
    confirmLabel: "Void Invoices",
    itemLabel: "invoices",
  },
  deleteDialog: {
    title: "Delete Draft Invoices",
    description: "Are you sure you want to permanently delete the selected draft invoices? This action cannot be undone.",
    itemLabel: "draft invoices",
  },
  actions: { post: batchPostInvoicesAction, void: batchVoidInvoicesAction, delete: batchDeleteInvoicesAction },
};

export function InvoiceTable({
  businessId,
  invoices,
  summary,
  customerOptions = [],
  projectOptions = [],
  customFields = [],
  customValues = {},
  serverSnapshot,
  footer,
  eInvoiceStatuses = null,
}: {
  businessId: string;
  invoices: InvoiceRow[];
  /** E-invoice status per invoice; null hides the column (e-invoicing not in use or not visible). */
  eInvoiceStatuses?: Record<string, EInvoiceStatus> | null;
  summary: InvoiceListSummary;
  customerOptions?: Array<[string, string]>;
  projectOptions?: Array<[string, string]>;
  customFields?: CustomFieldColumn[];
  customValues?: Record<string, Record<string, string>>;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  const [emailModalOpen, setEmailModalOpen] = useState(false);

  const rows = useMemo(
    (): InvoiceListRow[] =>
      invoices.map((invoice) => ({
        id: invoice.id,
        number: invoice.invoiceNumber,
        partyName: invoice.customerName,
        partyEmail: invoice.customerEmail,
        date: invoice.invoiceDate,
        dueDate: invoice.dueDate,
        totalMinor: invoice.totalMinor,
        balanceMinor: invoice.balanceMinor,
        currencyCode: invoice.currencyCode,
        currencyMinorUnit: invoice.currencyMinorUnit,
        documentStatus: invoice.documentStatus,
        paymentStatus: invoice.paymentStatus,
        customValues: customValues[invoice.id],
      })),
    [invoices, customValues],
  );

  const extraColumns = useMemo(() => {
    const extra: InvoiceListExtraColumn[] = [];
    if (eInvoiceStatuses) {
      extra.push({
        id: "eInvoiceStatus",
        label: "E-invoice",
        defaultVisible: true,
        column: {
          id: "eInvoiceStatus",
          header: "E-invoice",
          enableSorting: false,
          cell: ({ row }: any) => (
            <EInvoiceListCell status={eInvoiceStatuses[row.original.id]} documentHref={`/b/${businessId}/sales/invoices/${row.original.id}`} />
          ),
        },
      });
    }
    for (const field of customFields) {
      extra.push({
        id: field.id,
        label: field.name,
        defaultVisible: false,
        column: {
          accessorKey: field.id,
          header: field.name,
          enableSorting: false,
          cell: ({ row }: any) => {
            const val = row.original.customValues?.[field.id];
            return <span className="text-muted-foreground">{formatCustomFieldValue(field.fieldType, val)}</span>;
          },
        },
      });
    }
    return extra;
  }, [businessId, customFields, eInvoiceStatuses]);

  const isEditLocked = useCallback((row: InvoiceListRow) => eInvoiceLocksSource(eInvoiceStatuses?.[row.id]), [eInvoiceStatuses]);

  return (
    <InvoiceListTable
      businessId={businessId}
      rows={rows}
      config={CONFIG}
      summary={summary}
      partyOptions={customerOptions}
      projectOptions={projectOptions}
      serverSnapshot={serverSnapshot}
      footer={footer}
      extraColumns={extraColumns}
      isEditLocked={isEditLocked}
      renderBatchActions={({ isPending }) => (
        <Button press
          permission="export"
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setEmailModalOpen(true)}
          disabled={isPending}
          className="h-8 gap-1.5 text-xs"
        >
          <Mail className="size-3.5" /> Email Invoices
        </Button>
      )}
      renderBatchDialogs={({ selected, clearSelection }) => (
        <BatchEmailModal
          open={emailModalOpen}
          onOpenChange={setEmailModalOpen}
          businessId={businessId}
          invoices={selected.map((inv) => ({
            id: inv.id,
            invoiceNumber: inv.number,
            customerName: inv.partyName,
            customerEmail: inv.partyEmail,
            totalMinor: inv.totalMinor,
            currencyCode: inv.currencyCode,
          }))}
          onSuccess={clearSelection}
        />
      )}
    />
  );
}
