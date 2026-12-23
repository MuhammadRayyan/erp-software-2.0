"use client";

import { useMemo } from "react";
import { NoteDocumentTable, type NoteDocumentTableConfig } from "@/components/documents/note-document-table";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import type { EInvoiceDisplayStatus } from "@/modules/einvoicing/domain/status";
import type { CreditNoteStatus } from "./credit-note-service";

type Row = {
  id: string;
  credit_note_number: string;
  customer_name: string;
  source_invoice_id: string;
  invoice_number: string;
  date: string;
  total_minor: number;
  currency_code: string;
  currency_minor_unit: number;
  document_status: CreditNoteStatus;
  projectIds: string[];
  projectNames: string[];
};

const CONFIG: NoteDocumentTableConfig = {
  kind: "sales-credit-note",
  basePath: "/sales/credit-notes",
  storageKey: "sales-credit-notes",
  documentType: "Credit note",
  numberHeader: "Credit note",
  listName: "credit notes",
  noun: "Credit note",
  party: { param: "customerId", label: "Customer", plural: "customers", byName: true },
  columnIds: { number: "credit_note_number", party: "customer_name", date: "date", total: "total_minor", status: "document_status" },
  projectColumn: true,
  invoice: { columnId: "source_invoice_id", label: "Invoice", basePath: "/sales/invoices", menuLabel: "View invoice" },
  minWidth: "min-w-table-xl",
  totalLabel: "Total credited",
};

export function CreditNoteTable({
  businessId,
  creditNotes,
  serverSnapshot,
  initialFrom = "",
  initialTo = "",
  eInvoiceStatuses = null,
}: {
  businessId: string;
  creditNotes: Row[];
  /** E-invoice status per credit note; null hides the column (e-invoicing not in use or not visible). */
  eInvoiceStatuses?: Record<string, EInvoiceDisplayStatus> | null;
  serverSnapshot?: ColumnVisibility;
  initialFrom?: string;
  initialTo?: string;
}) {
  const rows = useMemo(
    () =>
      creditNotes.map((note) => ({
        id: note.id,
        number: note.credit_note_number,
        // The customer filter has always matched by name.
        partyId: note.customer_name,
        partyName: note.customer_name,
        date: note.date,
        searchText: `${note.credit_note_number} ${note.customer_name} ${note.invoice_number} ${note.projectNames.join(" ")}`,
        invoiceId: note.source_invoice_id,
        invoiceNumber: note.invoice_number,
        totalMinor: note.total_minor,
        currencyCode: note.currency_code,
        currencyMinorUnit: note.currency_minor_unit,
        status: note.document_status,
        projectIds: note.projectIds,
        projectNames: note.projectNames,
      })),
    [creditNotes],
  );
  return (
    <NoteDocumentTable
      businessId={businessId}
      rows={rows}
      config={CONFIG}
      serverSnapshot={serverSnapshot}
      initialFrom={initialFrom}
      initialTo={initialTo}
      eInvoiceStatuses={eInvoiceStatuses}
    />
  );
}
