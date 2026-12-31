"use client";

import { REFUND_OR_CANCEL, VOID } from "@/lib/undo-words";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAccountFeature } from "@/components/permissions-provider";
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
import type { EInvoiceDisplayStatus } from "@/modules/einvoicing/domain/status";
import { EInvoiceListCell, eInvoiceLocksSource } from "@/modules/einvoicing/ui/status";

export type InvoiceRow = {
  id: string;
  invoiceNumber: string;
  /** The customer's own number for it, such as their purchase order. */
  reference?: string | null;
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
  cancelledWithNote?: boolean;
  orderId?: string | null;
  orderNumber?: string | null;
  projectIds: string[];
  projectNames: string[];
};

const filterLabels: Record<string, string> = {
  "document:draft": "Draft",
  "document:pending_approval": "Pending approval",
  "document:posted": "Posted",
  "document:void": "Cancelled",
  "payment:open": "Open (all unsettled)",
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
    reference: { id: "reference", header: "Reference", label: "Reference", csvHeader: "Reference", hidden: true },
    order: { id: "orderNumber", header: "Order", label: "Order", csvHeader: "Sales Order", basePath: "/sales/orders" },
    date: { id: "invoiceDate", header: "Invoice date" },
    due: { id: "dueDate", header: "Due date", label: "Due date" },
    total: { id: "totalMinor", header: "Total" },
    balance: { id: "balanceMinor", header: "Balance", label: "Balance" },
    payment: { id: "paymentStatus", header: "Status", label: "Status" },
    document: { id: "documentStatus", header: "Document status", label: "Document status" },
  },
  renderPaymentStatus: (status) => <PaymentStatusBadge status={status as PaymentStatus} />,
  renderDocumentStatus: (status) => <DocumentStatusBadge status={status as DocumentStatus} />,
  statusFilterLabel: (token) => filterLabels[token] ?? token,
  payment: { kind: "receipt" },
  totals: { totalLabel: "Total invoiced", balanceLabel: "Balance due", overdueValue: (count) => String(count) },
  postedToast: (count) => `Posted ${count} ${count === 1 ? "invoice" : "invoices"}.`,
  voidDialog: {
    title: "Cancel selected invoices",
    description:
      `They stay in the list and no longer count. Drafts are not affected; delete them separately. For invoices that were paid or emailed, use ${REFUND_OR_CANCEL} on the invoice.`,
    confirmLabel: `${VOID} invoices`,
    itemLabel: "invoices",
  },
  deleteDialog: {
    title: "Delete draft invoices",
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
  eInvoiceStatuses?: Record<string, EInvoiceDisplayStatus> | null;
  summary: InvoiceListSummary;
  customerOptions?: Array<[string, string]>;
  projectOptions?: Array<[string, string]>;
  customFields?: CustomFieldColumn[];
  customValues?: Record<string, Record<string, string>>;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  // No batch email while the platform admin has emailing documents off for the account.
  const emailOn = useAccountFeature("email.send_documents");

  const rows = useMemo(
    (): InvoiceListRow[] =>
      invoices.map((invoice) => ({
        id: invoice.id,
        number: invoice.invoiceNumber,
        reference: invoice.reference ?? undefined,
        partyId: invoice.customerId,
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
        cancelledWithNote: invoice.cancelledWithNote,
        orderId: invoice.orderId,
        orderNumber: invoice.orderNumber,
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
      renderBatchActions={emailOn ? ({ isPending }) => (
        <Button press
          permission="export"
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setEmailModalOpen(true)}
          disabled={isPending}
          className="h-8 gap-1.5 text-xs"
        >
          <Mail className="size-3.5" /> Email invoices
        </Button>
      ) : undefined}
      renderBatchDialogs={emailOn ? ({ selected, clearSelection }) => (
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
      ) : undefined}
    />
  );
}
